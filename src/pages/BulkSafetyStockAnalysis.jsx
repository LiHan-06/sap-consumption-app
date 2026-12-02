import { useState } from 'react'
import * as XLSX from 'xlsx'

const ISSUE_MOVEMENTS = new Set(['261', '543', '685'])
const RETURN_MOVEMENTS = new Set(['262', '544', '686'])

const numberFormat = new Intl.NumberFormat('zh-TW', {
  maximumFractionDigits: 3,
})

function formatNumber(value) {
  return value === null || value === undefined
    ? '—'
    : numberFormat.format(value)
}

function normalizeDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getFullYear()
    const month = String(value.getMonth() + 1).padStart(2, '0')
    const day = String(value.getDate()).padStart(2, '0')

    return `${year}-${month}-${day}`
  }

  const text = String(value ?? '').trim()
  const match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/)

  if (!match) return ''

  const [, year, month, day] = match
  const parsedDate = new Date(
    Number(year),
    Number(month) - 1,
    Number(day)
  )

  if (
    parsedDate.getFullYear() !== Number(year) ||
    parsedDate.getMonth() !== Number(month) - 1 ||
    parsedDate.getDate() !== Number(day)
  ) {
    return ''
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function getMonthKeys(startDate, endDate) {
  const [startYear, startMonth] = startDate
    .slice(0, 7)
    .split('-')
    .map(Number)
  const [endYear, endMonth] = endDate
    .slice(0, 7)
    .split('-')
    .map(Number)

  const monthKeys = []
  let year = startYear
  let month = startMonth

  while (year < endYear || (year === endYear && month <= endMonth)) {
    monthKeys.push(`${year}-${String(month).padStart(2, '0')}`)
    month += 1

    if (month > 12) {
      year += 1
      month = 1
    }
  }

  return monthKeys
}

function roundUp(value) {
  return value < 0 ? Math.floor(value) : Math.ceil(value)
}

function getYearSlots(years) {
  const latestYear = years[years.length - 1]

  return [latestYear, latestYear - 1, latestYear - 2]
}

function calculateResults(rows, startDate, endDate, monthKeys, years) {
  const grouped = new Map()

  rows.forEach((row) => {
    const date = normalizeDate(row.過帳日期)
    const material = String(row.物料 ?? '').trim()
    const movement = String(row.異動類型 ?? '').trim()

    if (
      !date ||
      date < startDate ||
      date > endDate ||
      !material ||
      (!ISSUE_MOVEMENTS.has(movement) && !RETURN_MOVEMENTS.has(movement))
    ) {
      return
    }

    const rawQuantity = row.以輸入單位表示的數量
    const quantityText = typeof rawQuantity === 'string'
      ? rawQuantity.replace(/,/g, '').trim()
      : rawQuantity
    const parsedQuantity = Number(quantityText)
    const quantity = Number.isFinite(parsedQuantity)
      ? Math.abs(parsedQuantity)
      : 0
    const month = date.slice(0, 7)

    if (!grouped.has(material)) {
      grouped.set(material, new Map())
    }

    const materialMonths = grouped.get(material)

    if (!materialMonths.has(month)) {
      materialMonths.set(month, { issue: 0, returned: 0 })
    }

    const totals = materialMonths.get(month)

    if (ISSUE_MOVEMENTS.has(movement)) {
      totals.issue += quantity
    } else {
      totals.returned += quantity
    }
  })

  const yearSlots = getYearSlots(years)

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'zh-TW'))
    .map(([material, materialMonths]) => {
      const monthlyNet = new Map(
        monthKeys.map((month) => {
          const totals = materialMonths.get(month) || {
            issue: 0,
            returned: 0,
          }

          return [month, totals.issue - totals.returned]
        })
      )

      const annualResults = years.map((year) => {
        const yearMonths = monthKeys.filter((month) =>
          month.startsWith(`${year}-`)
        )
        const annualNet = yearMonths.reduce(
          (sum, month) => sum + monthlyNet.get(month),
          0
        )
        let peakThreeMonth = null
        let peakThreeMonthRange = null

        for (let index = 0; index <= yearMonths.length - 3; index += 1) {
          const window = yearMonths.slice(index, index + 3)
          const total = window.reduce(
            (sum, month) => sum + monthlyNet.get(month),
            0
          )

          if (peakThreeMonth === null || total > peakThreeMonth) {
            peakThreeMonth = total
            peakThreeMonthRange =
              `${window[0].replace('-', '/')}～${window[2].replace('-', '/')}`
          }
        }

        return {
          year,
          monthCount: yearMonths.length,
          monthlyAverage: roundUp(annualNet / yearMonths.length),
          peakThreeMonth,
          peakThreeMonthRange,
        }
      })

      const annualByYear = new Map(
        annualResults.map((item) => [item.year, item])
      )

      const weightedAnnualValues = yearSlots.map((year) =>
        annualByYear.get(year)?.monthlyAverage
      )
      const weightedPeakValues = yearSlots.map((year) =>
        annualByYear.get(year)?.peakThreeMonth
      )

      const weightedMonthlyAverage = weightedAnnualValues.every(
        (value) => value !== undefined
      )
        ? roundUp(
            weightedAnnualValues[0] * 0.5 +
              weightedAnnualValues[1] * 0.3 +
              weightedAnnualValues[2] * 0.2
          )
        : null

      const weightedPeak = weightedPeakValues.every(
        (value) => value !== undefined && value !== null
      )
        ? roundUp(
            weightedPeakValues[0] * 0.5 +
              weightedPeakValues[1] * 0.3 +
              weightedPeakValues[2] * 0.2
          )
        : null

      return {
        material,
        annualResults: [...annualResults].reverse(),
        annualByYear,
        yearSlots,
        weightedMonthlyAverage,
        weightedPeak,
      }
    })
}

export default function BulkSafetyStockAnalysis({ importedRows = [] }) {
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [results, setResults] = useState([])
  const [appliedYears, setAppliedYears] = useState([])
  const [hasSearched, setHasSearched] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const invalidDateRange =
    Boolean(startDate && endDate && startDate > endDate)
  const yearCount = startDate && endDate
    ? Number(endDate.slice(0, 4)) - Number(startDate.slice(0, 4)) + 1
    : 0
  const exceedsYearLimit = yearCount > 3

  function handleSearch() {
    setErrorMessage('')
    setHasSearched(false)
    setResults([])
    setAppliedYears([])

    if (!startDate || !endDate) {
      setErrorMessage('請選擇起始及結束過帳日期。')
      return
    }

    if (invalidDateRange) {
      setErrorMessage('起始日期不可晚於結束日期。')
      return
    }

    if (exceedsYearLimit) {
      setErrorMessage('查詢區間最多可涵蓋三個日曆年度。')
      return
    }

    const monthKeys = getMonthKeys(startDate, endDate)
    const years = [...new Set(
      monthKeys.map((month) => Number(month.slice(0, 4)))
    )]

    setResults(
      calculateResults(importedRows, startDate, endDate, monthKeys, years)
    )
    setAppliedYears(years)
    setHasSearched(true)
  }

  function handleExportExcel() {
    if (!hasSearched || results.length === 0) return

    const yearSlots = getYearSlots(appliedYears)
    const headers = [
      '物料',
      '目前安庫',
      '三年月均加權',
      `${yearSlots[0]} 年月均`,
      `${yearSlots[1]} 年月均`,
      `${yearSlots[2]} 年月均`,
      '三年高峰加權',
      `${yearSlots[0]} 年高峰三個月加總`,
      `${yearSlots[1]} 年高峰三個月加總`,
      `${yearSlots[2]} 年高峰三個月加總`,
      '建議安庫',
      '備註',
    ]

    const dataRows = results.map((item) => {
      const annualMeanValues = yearSlots.map((year) =>
        item.annualByYear.get(year)?.monthlyAverage ?? ''
      )
      const annualPeakValues = yearSlots.map((year) =>
        item.annualByYear.get(year)?.peakThreeMonth ?? ''
      )

      return [
        item.material,
        '',
        item.weightedMonthlyAverage ?? '',
        ...annualMeanValues,
        item.weightedPeak ?? '',
        ...annualPeakValues,
        '',
        '',
      ]
    })

    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...dataRows])
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, worksheet, '大批物料安庫分析')
    XLSX.writeFile(
      workbook,
      `大批物料安庫分析_${startDate}_${endDate}.xlsx`
    )
  }

  function handleBackToTop() {
    window.scrollTo({
      top: 0,
      behavior: 'smooth',
    })
  }

  return (
    <div className="container-fluid py-4">
      <div className="d-flex justify-content-end mb-4">
        <span className="badge bg-success-subtle text-success px-3 py-2">
          已載入 {importedRows.length} 筆資料
        </span>
      </div>

      <section className="card border-0 shadow-sm mb-4">
        <div className="card-body p-4">
          <div className="d-flex align-items-center flex-wrap gap-2 mb-3">
            <h6 className="fw-bold mb-0">
              <i className="bi bi-calendar-range me-2 text-primary" />
              選擇查詢日期
            </h6>
            <span className="text-secondary small">
              請以 3 年為一個區間段進行查詢。
            </span>
          </div>

          <div className="row g-3 align-items-end">
            <div className="col-12 col-md-4">
              <label
                htmlFor="bulk-start-date"
                className="form-label small fw-semibold"
              >
                起始過帳日期
              </label>
              <input
                id="bulk-start-date"
                type="date"
                className="form-control"
                value={startDate}
                onChange={(event) => {
                  setStartDate(event.target.value)
                  setHasSearched(false)
                  setErrorMessage('')
                }}
              />
            </div>

            <div className="col-12 col-md-4">
              <label
                htmlFor="bulk-end-date"
                className="form-label small fw-semibold"
              >
                結束過帳日期
              </label>
              <input
                id="bulk-end-date"
                type="date"
                className="form-control"
                value={endDate}
                min={startDate || undefined}
                onChange={(event) => {
                  setEndDate(event.target.value)
                  setHasSearched(false)
                  setErrorMessage('')
                }}
              />
            </div>

            <div className="col-12 col-md-4">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSearch}
              >
                <i className="bi bi-search me-2" />
                查詢
              </button>
            </div>
          </div>

          {(invalidDateRange || exceedsYearLimit || errorMessage) && (
            <div className="alert alert-warning mt-3 mb-0">
              {errorMessage ||
                (invalidDateRange
                  ? '起始日期不可晚於結束日期。'
                  : '查詢區間最多可涵蓋三個日曆年度。')}
            </div>
          )}
        </div>
      </section>

      <section className="card border-0 shadow-sm mb-4">
        <div className="card-body p-4">
          <div className="mb-3">
            <h5 className="fw-bold mb-1">大批物料安庫分析結果</h5>
            <p className="text-secondary small mb-0">
              {hasSearched
                ? `物料：${results.length} 種 ／ 查詢期間：${startDate} ～ ${endDate}`
                : '設定日期並查詢後，結果將顯示於此。'}
            </p>
          </div>

          {!hasSearched ? (
            <div className="text-center text-secondary py-5">
              <i className="bi bi-search fs-1" />
              <p className="mt-3 mb-0">請選擇日期區間後查詢。</p>
            </div>
          ) : results.length === 0 ? (
            <div className="text-center text-secondary py-5">
              <i className="bi bi-inbox fs-1" />
              <p className="mt-3 mb-0">
                查詢期間沒有符合異動類型的物料資料。
              </p>
            </div>
          ) : (
            <>
              {appliedYears.length < 3 && (
                <div className="alert alert-info">
                  查詢期間未涵蓋完整三個年度；缺少年度的加權欄位不會以零代替，
                  將顯示為「—」。
                </div>
              )}

              <div className="d-flex flex-column gap-3">
                {results.map((item) => (
                  <details
                    key={item.material}
                    className="border rounded"
                  >
                    <summary
                      className="p-3 fw-bold bg-light"
                      style={{ cursor: 'pointer' }}
                    >
                      <span>
                        <i className="bi bi-box-seam text-primary me-2" />
                        {item.material}
                      </span>
                      <span className="text-secondary small fw-normal ms-3">
                        三年月均加權：{formatNumber(item.weightedMonthlyAverage)}
                      </span>
                      <span className="text-secondary small fw-normal ms-3">
                        三年高峰加權：{formatNumber(item.weightedPeak)}
                      </span>
                    </summary>

                    <div className="p-3">
                      <div className="table-responsive">
                        <table className="table table-bordered align-middle text-center mb-0">
                          <thead className="table-light">
                            <tr>
                              <th>年度</th>
                              <th>月均淨耗用量</th>
                              <th>高峰三個月區間</th>
                              <th>高峰三個月淨耗用量合計</th>
                            </tr>
                          </thead>
                          <tbody>
                            {item.annualResults.map((annual) => (
                              <tr key={annual.year}>
                                <td>{annual.year} 年</td>
                                <td>{formatNumber(annual.monthlyAverage)}</td>
                                <td>{annual.peakThreeMonthRange || '—'}</td>
                                <td>
                                  {annual.peakThreeMonth === null
                                    ? '無完整的三個月查詢視窗'
                                    : formatNumber(annual.peakThreeMonth)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      <button
        type="button"
        className="btn btn-primary shadow d-flex flex-column align-items-center"
        onClick={handleExportExcel}
        disabled={!hasSearched || results.length === 0}
        title="匯出 Excel"
        aria-label="匯出 Excel"
        style={{
          position: 'fixed',
          top: '50%',
          right: '1rem',
          transform: 'translateY(-50%)',
          zIndex: 1050,
        }}
      >
        <i className="bi bi-file-earmark-excel mb-2" />
        <span style={{ writingMode: 'vertical-rl', textOrientation: 'upright' }}>
          匯出試算表
        </span>
      </button>

      <button
        type="button"
        className="btn btn-primary rounded-circle shadow d-flex align-items-center justify-content-center p-0"
        onClick={handleBackToTop}
        title="回到最上方"
        aria-label="回到最上方"
        style={{
          position: 'fixed',
          right: '24px',
          bottom: '24px',
          width: '48px',
          height: '48px',
          zIndex: 1000,
        }}
      >
        <span className="fw-bold">TOP</span>
      </button>
    </div>
  )
}

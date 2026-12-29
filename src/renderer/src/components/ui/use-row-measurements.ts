import { useEffect, useMemo, useRef } from 'react'

type RowHeight<TRow> = number | ((row: TRow) => number)

function rowMeasurements<TRow>(
  rows: readonly TRow[],
  key: (row: TRow) => string,
  height: RowHeight<TRow>
) {
  const source: { rows: readonly TRow[] | null; key: typeof key | null } = { rows, key }
  return {
    source,
    options: {
      estimateSize:
        typeof height === 'number'
          ? () => height
          : (index: number) => {
              const row = source.rows?.[index]
              return row === undefined ? 0 : height(row)
            },
      getItemKey: (index: number) => {
        const row = source.rows?.[index]
        return row === undefined || !source.key ? index : source.key(row)
      }
    }
  }
}

export function useRowMeasurements<TRow>(
  rows: readonly TRow[],
  key: (row: TRow) => string,
  height: RowHeight<TRow>
) {
  const { source, options } = useMemo(() => rowMeasurements(rows, key, height), [rows, key, height])
  // The virtualizer retains the first lookup. Release its inputs after a replacement commits.
  const first = useRef<typeof source | null>(source)
  useEffect(() => {
    if (first.current && first.current !== source) {
      first.current.rows = null
      first.current.key = null
      first.current = null
    }
  }, [source])
  return options
}

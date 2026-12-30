import { useLayoutEffect, useMemo, useRef } from 'react'
import type { HomeBotRow } from './bots/home-bot-rows'

/** A row kept from before its computer dropped counts nothing, so its bot's asks would leave Home. */
const countsNothing = (row: HomeBotRow): boolean =>
  row.kind === 'bot' && row.itemsNeedingYou === undefined

/** Home's bots, each one not read on this connection as it was last read: what it asked still stands. */
export function useBotsLastAsks(rows: readonly HomeBotRow[]): readonly HomeBotRow[] {
  const last = useRef<ReadonlyMap<string, HomeBotRow>>(new Map())
  const shown = useMemo(
    () =>
      rows.some(countsNothing)
        ? rows.map((row) => (countsNothing(row) ? (last.current.get(row.key) ?? row) : row))
        : rows,
    [rows]
  )
  useLayoutEffect(() => {
    last.current = new Map(shown.map((row) => [row.key, row]))
  }, [shown])
  return shown
}

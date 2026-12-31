import { useLayoutEffect, useMemo, useRef } from 'react'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HomeBotRow } from './bots/home-bot-rows'

/** Home's bots, each one not read on this connection as it was last read: what it asked still stands. */
export function useBotsLastAsks(
  rows: readonly HomeBotRow[],
  hostStates: Readonly<Record<string, ConnectionState>>
): readonly HomeBotRow[] {
  const last = useRef<ReadonlyMap<string, HomeBotRow>>(new Map())
  const shown = useMemo(() => {
    // A kept row counts nothing. One whose server is off behind a connected computer stays that way.
    const lost = (row: HomeBotRow): boolean =>
      row.kind === 'bot' &&
      row.itemsNeedingYou === undefined &&
      !(row.offline && hostStates[row.pairedHostId] === 'connected')
    return rows.some(lost)
      ? rows.map((row) => (lost(row) ? (last.current.get(row.key) ?? row) : row))
      : rows
  }, [rows, hostStates])
  useLayoutEffect(() => {
    last.current = new Map(shown.map((row) => [row.key, row]))
  }, [shown])
  return shown
}

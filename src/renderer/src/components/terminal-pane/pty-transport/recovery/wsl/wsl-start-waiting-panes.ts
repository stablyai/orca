import type { PtyTransportRecoveryState } from '../../pty-transport-types'

export const noWaitingPanes: ReadonlySet<number> = new Set()

const OPENING_PHASES: ReadonlySet<PtyTransportRecoveryState['phase']> = new Set([
  'connecting',
  'recovering',
  'backoff'
])

/** Still on its own way to a terminal that takes keys, with nothing for the user to do. */
export const isPaneOpening = (state: PtyTransportRecoveryState | null | undefined): boolean =>
  state != null && OPENING_PHASES.has(state.phase) && !state.waiting && !state.reason

export function withoutSettledPane(
  waiting: ReadonlySet<number>,
  paneId: number,
  state: PtyTransportRecoveryState | null
): ReadonlySet<number> {
  return waiting.has(paneId) && !isPaneOpening(state)
    ? new Set([...waiting].filter((id) => id !== paneId))
    : waiting
}

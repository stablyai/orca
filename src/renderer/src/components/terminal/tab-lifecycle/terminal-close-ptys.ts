import type { AppState } from '@/store/types'

/** Bound remote probe waits, then prompt: silence is unknown and must not authorize killing work (#10142). */
export const RUNNING_CLOSE_PROBE_TIMEOUT_MS = 4_000

/** Union liveness and layout PTYs because layout binds first during mount; stale handles fail open. */
export function collectTabPtyIds(
  state: Pick<AppState, 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>,
  terminalTabId: string
): string[] {
  const ptyIds = new Set<string>()
  for (const ptyId of state.ptyIdsByTabId?.[terminalTabId] ?? []) {
    if (ptyId) {
      ptyIds.add(ptyId)
    }
  }
  const ptyIdsByLeafId = state.terminalLayoutsByTabId?.[terminalTabId]?.ptyIdsByLeafId ?? {}
  for (const ptyId of Object.values(ptyIdsByLeafId)) {
    if (typeof ptyId === 'string' && ptyId) {
      ptyIds.add(ptyId)
    }
  }
  return [...ptyIds]
}

/** A split pane's PTYs. One no pane claims may be this pane's, so it counts too. */
export function collectLeafPtyIds(
  state: Pick<AppState, 'ptyIdsByTabId' | 'terminalLayoutsByTabId'>,
  terminalTabId: string,
  leafId: string
): string[] {
  const { [leafId]: own, ...siblings } =
    state.terminalLayoutsByTabId[terminalTabId]?.ptyIdsByLeafId ?? {}
  const siblingPtyIds = new Set(Object.values(siblings))
  return collectTabPtyIds(state, terminalTabId).filter((id) => id === own || !siblingPtyIds.has(id))
}

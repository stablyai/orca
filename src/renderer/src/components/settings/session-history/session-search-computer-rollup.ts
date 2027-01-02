import { compareDisplayName } from '#shared/worktree/display-name-order'

/** Checking probes are not evidence of offline hosts; neither count nor skip them as offline. */
export type SessionSearchComputerState = 'on' | 'off' | 'checking' | 'needs-update' | 'offline'

export type SessionSearchComputerEntry = {
  id: string
  name: string
  state: SessionSearchComputerState
}

export function isTurnOnableSessionSearchState(state: SessionSearchComputerState): boolean {
  return state === 'off'
}

// Usable servers share one rank, so an answer or a switch moves no row.
const STATE_RANK: Record<SessionSearchComputerState, number> = {
  on: 0,
  off: 0,
  checking: 0,
  'needs-update': 1,
  offline: 2
}

export function orderSessionSearchServers<T extends SessionSearchComputerEntry>(
  entries: readonly T[]
): T[] {
  return [...entries].sort((left, right) => {
    const byState = STATE_RANK[left.state] - STATE_RANK[right.state]
    return byState === 0 ? compareDisplayName(left.name, right.name) : byState
  })
}

import { visibleWithOverflow } from '#shared/list-overflow'
import { compareDisplayName } from '#shared/worktree/display-name-order'

/** Checking probes are not evidence of offline hosts; neither count nor skip them as offline. */
export type SessionSearchComputerState = 'on' | 'off' | 'checking' | 'needs-update' | 'offline'

export type SessionSearchComputerEntry = {
  id: string
  name: string
  state: SessionSearchComputerState
}

// This computer always takes the first of six rows.
const VISIBLE_SERVER_LIMIT = 5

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

/** Rows in order, and what "Enable everywhere" turns on, servers behind "Show more" included. */
export function arrangeSessionSearchServers<T extends SessionSearchComputerEntry>(
  entries: readonly T[],
  latestStates: Readonly<Record<string, SessionSearchComputerState>>,
  expanded: boolean
): { servers: T[]; shownCount: number; hiddenCount: number; turnOn: T[]; turnsOnHidden: boolean } {
  const servers = orderSessionSearchServers(entries)
  const { visible, hiddenCount } = visibleWithOverflow(servers, VISIBLE_SERVER_LIMIT)
  const shownCount = expanded ? servers.length : visible.length
  const isOff = (entry: T): boolean => latestStates[entry.id] === 'off'
  return {
    servers,
    shownCount,
    hiddenCount,
    turnOn: servers.filter(isOff),
    turnsOnHidden: servers.slice(shownCount).some(isOff)
  }
}

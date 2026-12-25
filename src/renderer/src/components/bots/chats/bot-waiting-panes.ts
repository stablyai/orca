import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { isAgentStatusFresh } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

export const agentStatusWaits = (entry: AgentStatusEntry): boolean =>
  !entry.sessionBoundary && (entry.state === 'blocked' || entry.state === 'waiting')

type WaitingPanes = ReadonlyMap<string, readonly string[]>
export const NO_WAITING_PANES: WaitingPanes = new Map()

/** Only revisit workspaces touched since the last read, even if their status stayed permission. */
export function createWaitingPanesSelector() {
  let watched: ReadonlySet<string> = new Set()
  let previous = NO_WAITING_PANES
  let journal: AppState['agentStatusByPaneKey']['projection']['worktreeChanges'] | undefined
  let cursor = 0
  return (
    { agentStatusByPaneKey: statuses }: Pick<AppState, 'agentStatusByPaneKey'>,
    ids: ReadonlySet<string>
  ): WaitingPanes => {
    const { projection } = statuses
    const changes = projection.worktreeChanges
    if (ids === watched && journal === changes && cursor === changes.cursor()) {
      return previous
    }
    const changed = journal === changes ? changes.since(cursor) : null
    const now = Date.now()
    let next: Map<string, readonly string[]> | undefined
    if (ids !== watched) {
      for (const id of previous.keys()) {
        if (!ids.has(id)) {
          next ??= new Map(previous)
          next.delete(id)
        }
      }
    }
    // A list change only needs fresh reads for new IDs and pending journal entries.
    for (const id of ids === watched && changed ? changed : ids) {
      if (!ids.has(id) || (changed && watched.has(id) && !changed.has(id))) {
        continue
      }
      const panes: string[] = []
      for (const key of projection.keys(id)) {
        const entry = statuses.get(key)
        if (entry && agentStatusWaits(entry) && isAgentStatusFresh(entry, now)) {
          panes.push(entry.paneKey)
        }
      }
      if (!shallow(previous.get(id) ?? [], panes)) {
        next ??= new Map(previous)
        if (panes.length) {
          next.set(id, panes)
        } else {
          next.delete(id)
        }
      }
    }
    watched = ids
    journal = changes
    cursor = changes.cursor()
    previous = next ?? previous
    return previous
  }
}

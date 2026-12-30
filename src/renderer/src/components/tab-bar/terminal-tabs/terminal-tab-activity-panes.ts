import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { parseAgentStatusPaneIdentity } from '#shared/agent-status/identity/agent-status-worktree-attribution'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'

export type ActivityPane = { key: string; tabId: string; paneId: string }
type ActivityPaneIndex = {
  statuses: AcceptedAgentStatuses
  cursor: number
  pending: number
  aliases: Map<string, string>
  byTab: Map<string, ActivityPane[]>
}

const addresses = new WeakMap<AgentStatusEntry, ActivityPane>()

export function terminalActivityPanes(
  statuses: AcceptedAgentStatuses,
  previous?: ActivityPaneIndex
): ActivityPaneIndex {
  const cursor = statuses.projection.changeCursor()
  const pending = statuses.replacementCount
  if (
    pending === 0 &&
    previous &&
    previous.pending === 0 &&
    statuses.sharesOwner(previous.statuses)
  ) {
    // Inserts, removals and reorders break journal continuity. A changed address also needs regrouping.
    const changed = statuses.projection.changesSince(previous.cursor)
    if (changed && sameAddresses(statuses, previous.aliases, changed)) {
      return { ...previous, statuses, cursor }
    }
  }
  const byTab = new Map<string, ActivityPane[]>()
  const aliases = new Map<string, string>()
  for (const [key, entry] of statuses.entries()) {
    const address = entry.paneKey || key
    if (address !== key) {
      aliases.set(key, address)
    }
    let pane = addresses.get(entry)
    if (!pane || pane.key !== key) {
      // Use the pane address even for a chat shown in a tab with another ID.
      const identity = parseAgentStatusPaneIdentity(address)
      if (!identity) {
        continue
      }
      pane = { key, ...identity }
      addresses.set(entry, pane)
    }
    const bucket = byTab.get(pane.tabId)
    if (bucket) {
      bucket.push(pane)
    } else {
      byTab.set(pane.tabId, [pane])
    }
  }
  return { statuses, cursor, pending, aliases, byTab }
}

function sameAddresses(
  statuses: AcceptedAgentStatuses,
  aliases: Map<string, string>,
  changed: ReadonlySet<string>
): boolean {
  for (const key of changed) {
    if ((statuses.get(key)?.paneKey || key) !== (aliases.get(key) ?? key)) {
      return false
    }
  }
  return true
}

import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  agentStatusEvidenceObservedAt
} from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { TerminalPaneLayoutNode } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { getTabIdFromPaneKey } from '../pane-authority/agent-status-pane-key-tab-binding'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

// Why: missed pane teardown can leak heavy live rows in any state and amplify every status-map copy (#9872).
export const MAX_LIVE_AGENT_STATUSES = 500

export type PaneLiveness = 'live' | 'dead' | 'unprovable'

export type EvictionCandidateKind = 'dead' | 'unprovable' | 'live-done' | 'live-active'

export type EvictionCandidateSpec = {
  kind: EvictionCandidateKind
  updatedAt: number
  /** Timestamp after which this candidate becomes stale, or null if it never expires. */
  expiresAt: number | null
}

const leavesByRoot = new WeakMap<TerminalPaneLayoutNode, ReadonlySet<string>>()

export function paneKeyCandidateTabIds(paneKey: string): string[] {
  const ids: string[] = []
  for (let colon = paneKey.indexOf(':'); colon !== -1; colon = paneKey.indexOf(':', colon + 1)) {
    ids.push(paneKey.slice(0, colon))
  }
  return ids
}

function rootHasLeaf(root: TerminalPaneLayoutNode, leafId: string): boolean {
  let leaves = leavesByRoot.get(root)
  if (!leaves) {
    const found = new Set<string>()
    const stack = [root]
    while (stack.length > 0) {
      const node = stack.pop()!
      if (node.type === 'leaf') {
        found.add(node.leafId)
      } else {
        stack.push(node.first, node.second)
      }
    }
    leavesByRoot.set(root, (leaves = found))
  }
  return leaves.has(leafId)
}

// Existing chat tabs and exact terminal leaves prove placement without mounting the workspace.
export function classifyPaneKeyLiveness(
  layouts: AppState['terminalLayoutsByTabId'],
  representedTabs?: Pick<ReadonlyMap<string, Tab>, 'get'>,
  openTerminalTabs?: Pick<ReadonlyMap<string, unknown>, 'has'>
): (paneKey: string) => PaneLiveness {
  return (paneKey) => {
    const tab = representedTabs?.get(paneKey)
    if (tab?.contentType === 'agent-session' && chatPaneKey(tab.entityId) === paneKey) {
      return 'live'
    }
    let hasOpenTabWithoutLayout = false
    for (const tabId of paneKeyCandidateTabIds(paneKey)) {
      const root = layouts[tabId]?.root
      if (root) {
        if (rootHasLeaf(root, paneKey.slice(tabId.length + 1))) {
          return 'live'
        }
      } else if (openTerminalTabs?.has(tabId)) {
        hasOpenTabWithoutLayout = true
      }
    }
    if (hasOpenTabWithoutLayout) {
      return 'live'
    }
    const tabId = getTabIdFromPaneKey(paneKey)
    return tabId !== null && layouts[tabId]?.root ? 'dead' : 'unprovable'
  }
}

// Background live done/stale rows are intentionally evictable over capacity and stay absent until their next status update.
export function classifyEvictionCandidate(
  entry: AgentStatusEntry,
  liveness: PaneLiveness
): EvictionCandidateSpec | null {
  if (liveness === 'dead') {
    return { kind: 'dead', updatedAt: entry.updatedAt, expiresAt: null }
  }
  if (liveness === 'unprovable') {
    return {
      kind: 'unprovable',
      updatedAt: entry.updatedAt,
      expiresAt: entry.updatedAt + AGENT_STATUS_STALE_AFTER_MS
    }
  }
  // Placed sleeping panes must remain visible and resumable (#53209).
  if (entry.paneSleep !== undefined) {
    return null
  }
  const isUnconfirmed = entry.restoredUnconfirmed === true
  const isHostOwned = entry.structuredHostOwned === true
  const evidenceAt = agentStatusEvidenceObservedAt(entry)
  if (entry.state === 'done') {
    return {
      kind: 'live-done',
      updatedAt: entry.updatedAt,
      expiresAt: isUnconfirmed
        ? -Infinity
        : isHostOwned
          ? null
          : evidenceAt + AGENT_STATUS_STALE_AFTER_MS
    }
  }
  if (!isUnconfirmed && (isHostOwned || entry.state === 'waiting' || entry.state === 'blocked')) {
    return null
  }
  return {
    kind: 'live-active',
    updatedAt: entry.updatedAt,
    expiresAt: isUnconfirmed ? -Infinity : evidenceAt + AGENT_STATUS_STALE_AFTER_MS
  }
}

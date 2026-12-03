import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { TabActivationIntent } from '../../../../shared/workspace-layout/tab-groups/tab-activation-intent'

// Matches the 15s client RPC timeout so a stalled sleep never queues an activation indefinitely.
export const WORKTREE_SLEEP_SETTLE_TIMEOUT_MS = 15_000

export type MobileSessionTabActivationOptions = {
  beforeActivate?: (target: { sessionId?: string; worktreeId: string }) => void
  includeAgentSenders?: boolean
  notifyClients?: boolean
  clientNavigationId?: string
  navigation?: RuntimeNavigationTarget
  intent?: TabActivationIntent
  signal?: AbortSignal
}

export function assertMobileSessionTabActivationActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error('request_aborted')
  }
}

export function findMobileSessionActivationTab(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  leafId?: string
): RuntimeMobileSessionTabsSnapshot['tabs'][number] | undefined {
  const directTab = snapshot?.tabs.find((candidate) => candidate.id === tabId)
  return leafId
    ? ((directTab?.type === 'terminal' && directTab.leafId === leafId ? directTab : undefined) ??
        snapshot?.tabs.find(
          (c) => c.type === 'terminal' && c.parentTabId === tabId && c.leafId === leafId
        ))
    : (directTab ??
        snapshot?.tabs.find((c) => c.type === 'terminal' && c.parentTabId === tabId) ??
        snapshot?.tabs.find((c) => c.type === 'browser' && c.browserWorkspaceId === tabId))
}

export function findActiveTerminalSibling(
  callerSnapshot: RuntimeMobileSessionTabsResult,
  currentTab: RuntimeMobileSessionTerminalTab,
  tabId: string,
  leafId: string | undefined
):
  | Extract<RuntimeMobileSessionTabsResult['tabs'][number], { type: 'terminal' }>
  | null
  | undefined {
  if (currentTab.id === tabId || leafId) {
    return null
  }
  return callerSnapshot.tabs.find(
    (
      candidate
    ): candidate is Extract<RuntimeMobileSessionTabsResult['tabs'][number], { type: 'terminal' }> =>
      candidate.type === 'terminal' &&
      candidate.parentTabId === currentTab.parentTabId &&
      candidate.isActive
  )
}

export function buildPendingTerminalActivationTrigger(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab,
  opts: { automatic: boolean; targetsHost: boolean }
) {
  const targetGroupId = snapshot.tabGroups?.find((group) =>
    group.tabOrder.includes(tab.parentTabId)
  )?.id
  // An explicit tab open is the user's act; an automatic probe never starts a stopped distro.
  return {
    automatic: opts.automatic,
    targetsHost: opts.targetsHost,
    targetGroupId,
    ...(opts.automatic ? {} : { wslUserAct: true as const })
  }
}

export function requireMobileSessionTerminalTab(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  leafId: string | undefined,
  signal: AbortSignal | undefined
): {
  currentSnapshot: RuntimeMobileSessionTabsSnapshot
  currentTab: RuntimeMobileSessionTerminalTab
} {
  assertMobileSessionTabActivationActive(signal)
  const currentTab = findMobileSessionActivationTab(snapshot, tabId, leafId)
  if (!snapshot || currentTab?.type !== 'terminal') {
    throw new Error('tab_not_found')
  }
  return { currentSnapshot: snapshot, currentTab }
}

export function pendingTerminalSessionId(tab: RuntimeMobileSessionTerminalTab): string | undefined {
  return tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? undefined
}

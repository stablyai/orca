import type { AgentSessionStoreState } from './agent-session-store-state'

/** The tab and idle chat a guarded close read; any change since then refuses the write. */
export type ExpectedAgentSessionTab = {
  tabId: string
  workspaceId: string
  updatedAt: number
  runtimeFence: number
}

export type AgentSessionTabVisibilityOptions = {
  writerFence?: Int32Array
  expected?: ExpectedAgentSessionTab
  check?: () => void
  capture?: (tabId: string | null) => void
  /** Hide the tab but keep the chat open (see `isSessionInBackground`). */
  background?: boolean
  now?: number
}

export function assertExpectedAgentSessionTab(
  state: AgentSessionStoreState,
  sessionId: string,
  currentTabId: string | null,
  expected: ExpectedAgentSessionTab
): void {
  const record = state.records.get(sessionId)
  if (
    currentTabId !== expected.tabId ||
    record?.location.workspaceId !== expected.workspaceId ||
    record.updatedAt !== expected.updatedAt ||
    record.lease.runtimeFence !== expected.runtimeFence ||
    record.lease.claimStatus !== 'released' ||
    record.lease.ownerProcess !== null ||
    record.lease.reservedSpawnToken !== null ||
    record.lease.unreconciled ||
    record.lastTurn?.state !== 'settled'
  ) {
    throw new Error('chat_tab_changed')
  }
}

import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { resetWebSessionFocusIntentForTests } from '../navigation/web-session-focus-intent'
import { resetWebSessionCloseIntentForTests } from '../closing/web-session-close-intent'
import { resetWebSessionReorderIntentForTests } from '../navigation/web-session-reorder-intent'
import { resetWebAgentSessionHandoffsForTests } from '../../hosted-terminals/creation/agent-launch/web-agent-session-handoff'
import { resetWebRuntimeInitialTerminalBootstrapForTests } from '../initial-terminal/web-runtime-initial-terminal-bootstrap'
import { resetWebSessionTabsSnapshotFreshnessForTests } from '../tracking/tracking-lifecycle'
import type { WebSessionTabsSyncState } from '../state'
import '../../browser/creation/web-runtime-browser-creation'

export const WT = 'repo::/worktree'
export const ENV = 'web-env-1'
export const NOW = 1_700_000_000_000
export const LEAF_ID = '11111111-1111-4111-8111-111111111111'
export const SECOND_LEAF_ID = '22222222-2222-4222-8222-222222222222'
export const HOST_SURFACE_ID = `host-tab-1::${LEAF_ID}`

/** Drops every module-level intent/freshness record shared across the sync suites. */
export function resetWebSessionTabsSyncTestState(): void {
  resetWebSessionTabsSnapshotFreshnessForTests()
  resetWebSessionFocusIntentForTests()
  resetWebSessionCloseIntentForTests()
  resetWebSessionReorderIntentForTests()
  resetWebAgentSessionHandoffsForTests()
  resetWebRuntimeInitialTerminalBootstrapForTests()
}

export function makeState(
  overrides: Partial<WebSessionTabsSyncState> = {}
): WebSessionTabsSyncState {
  return {
    activeBrowserTabId: null,
    activeBrowserTabIdByWorktree: {},
    activeFileId: null,
    activeFileIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabId: null,
    activeTabIdByWorktree: {},
    activeTabType: 'terminal',
    activeTabTypeByWorktree: {},
    activeWorktreeId: WT,
    agentStatusByPaneKey: acceptedAgentStatuses(Object.entries({})),
    agentStatusEpoch: 0,
    browserCertificateFailuresByPageId: {},
    browserAudiblePageIds: {},
    browserAudioMutedTabIds: {},
    browserPagesByWorkspace: {},
    browserTabsByWorktree: {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    openFiles: [],
    editorBuffers: {},
    ptyIdsByTabId: {},
    remoteBrowserPageHandlesByPageId: {},
    tabBarOrderByWorktree: {},
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabsByWorktree: {},
    unreadTerminalTabs: {},
    sortEpoch: 0,
    ...overrides
  }
}

export function makeSnapshot(
  tabs: RuntimeMobileSessionTabsResult['tabs'],
  overrides: Partial<RuntimeMobileSessionTabsResult> = {}
): RuntimeMobileSessionTabsResult {
  return {
    worktree: WT,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'host-group-1',
    activeTabId: tabs.find((tab) => tab.type === 'terminal' && tab.isActive)?.id ?? null,
    activeTabType: 'terminal',
    tabs,
    ...overrides
  }
}

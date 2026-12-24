import { vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { clearRuntimeCompatibilityCache as clearRuntimeCompatibilityCacheForTests } from '../../../rpc/compatibility/runtime-compatibility-cache'
import { resetWebSessionFocusIntentForTests } from '../../../web-session-tabs-sync/navigation/web-session-focus-intent'

export const ENVIRONMENT_ID = 'web-env-1'
export const WORKTREE_ID = 'repo::/worktree'

type SessionMock = ReturnType<typeof vi.fn>

/** Mock surface every web-runtime-session test file declares via `vi.hoisted`. */
type WebRuntimeSessionMocks = {
  getState: SessionMock
  setState: SessionMock
  subscribe: SessionMock
  setActiveWorktree: SessionMock
  createBrowserTab: SessionMock
  closeEmptyGroup: SessionMock
  moveUnifiedTabToGroup: SessionMock
  setRemoteBrowserPageHandle: SessionMock
  focusBrowserTabInWorktree: SessionMock
  applyWebSessionTabsSnapshot: SessionMock
  decideWebSessionTabsSnapshot: SessionMock
  resolveHostSessionTabIdForWebSessionTab: SessionMock
  deliverLaunchPromptToAgentTab: SessionMock
  hasMaterializedWebRuntimeBrowserPage: SessionMock
}

export function makeSnapshot(): RuntimeMobileSessionTabsResult {
  return {
    worktree: WORKTREE_ID,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}

export function stubTerminalCreateEnvironment(mocks: WebRuntimeSessionMocks): void {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  mocks.getState.mockReturnValue({
    runtimeStatusByEnvironmentId: new Map(),
    settings: {
      activeRuntimeEnvironmentId: ENVIRONMENT_ID
    },
    activeWorktreeId: WORKTREE_ID,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {},
    createBrowserTab: mocks.createBrowserTab,
    setRemoteBrowserPageHandle: mocks.setRemoteBrowserPageHandle,
    focusBrowserTabInWorktree: mocks.focusBrowserTabInWorktree,
    setActiveWorktree: mocks.setActiveWorktree
  })
  mocks.setState.mockImplementation((updater: (state: unknown) => unknown) => {
    updater({
      state: 'before',
      activeWorktreeId: WORKTREE_ID
    })
  })
  mocks.applyWebSessionTabsSnapshot.mockReturnValue({ state: 'after' })
  mocks.resolveHostSessionTabIdForWebSessionTab.mockReturnValue(null)
  mocks.deliverLaunchPromptToAgentTab.mockResolvedValue(true)
}

export function resetTerminalCreateEnvironment(): void {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCacheForTests()
  resetWebSessionFocusIntentForTests()
  vi.clearAllMocks()
}

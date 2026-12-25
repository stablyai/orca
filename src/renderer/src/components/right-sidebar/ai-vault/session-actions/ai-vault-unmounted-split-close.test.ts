import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  capturedPanesByTabId,
  disposeAllParkedTerminalWatchers
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import {
  admitTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/components/terminal-pane/provider-notices/terminal-notice-lifetime'
import { createTerminalPtyReleaseActions } from '@/store/terminals/pty/terminal-pty-release'
import type { AppStoreGet, AppStoreSet } from '@/store/types'

const {
  closeTerminalTab,
  commitTerminalSurfaceClose,
  getStoreState,
  resolveStructuredAgentSessionOwner,
  startTerminalTabProviderRetirement
} = vi.hoisted(() => ({
  closeTerminalTab: vi.fn(),
  commitTerminalSurfaceClose: vi.fn(),
  getStoreState: vi.fn(),
  resolveStructuredAgentSessionOwner: vi.fn(),
  startTerminalTabProviderRetirement: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner
}))
vi.mock('@/store/terminals/retirement/terminal-tab-close-providers', () => ({
  startTerminalTabProviderRetirement
}))
vi.mock('@/store/terminals/retirement/terminal-surface-close-intent', () => ({
  commitTerminalSurfaceClose
}))

const { closeAiVaultSessionTabs } = await import('./ai-vault-session-delete-tabs')

const LEAF_A = '44444444-4444-4444-8444-444444444444'
const LEAF_B = '55555555-5555-4555-8555-555555555555'
const LEAF_C = '66666666-6666-4666-8666-666666666666'
const LEAF_D = '77777777-7777-4777-8777-777777777777'

function makeSession(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'row-1',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'codex',
    sessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    title: 'Test session',
    cwd: '/repo',
    branch: null,
    model: null,
    filePath:
      '/home/.codex/sessions/2026/11/18/rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-11-18T10:00:00.000Z',
    messageCount: 2,
    totalTokens: 100,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: 'codex resume 0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    subagent: null,
    ...overrides
  }
}

function makeSplitLayout(
  firstLeafId: string,
  firstPtyId: string,
  secondLeafId: string,
  secondPtyId: string
): TerminalLayoutSnapshot {
  return {
    root: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', leafId: firstLeafId },
      second: { type: 'leaf', leafId: secondLeafId }
    },
    activeLeafId: secondLeafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { [firstLeafId]: firstPtyId, [secondLeafId]: secondPtyId }
  }
}

type HarnessState = {
  agentStatusByPaneKey: Map<string, Record<string, unknown>>
  agentConversationsByPaneKey: Record<string, unknown>
  sleepingAgentSessionsByPaneKey: Record<string, unknown>
  tabsByWorktree: Record<string, { id: string; ptyId: string | null }[]>
  unifiedTabsByWorktree: Record<string, unknown[]>
  ptyIdsByTabId: Record<string, string[]>
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot>
  lastKnownRelayPtyIdByTabId: Record<string, string>
  deferredSshSessionIdsByTabId: Record<string, string>
  pendingReconnectPtyIdByTabId: Record<string, string>
  pendingPtyShutdownIds: Record<string, boolean>
  suppressedPtyExitIds: Record<string, boolean>
  pendingPaneAccountRestarts: Record<string, 'codex' | 'claude'>
  codexRestartNoticeByPtyId: Record<
    string,
    { previousAccountLabel: string; nextAccountLabel: string; dismissed: boolean }
  >
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>
  settings: { terminalMainSideEffectAuthority?: boolean } | null
  worktreesByRepo: Record<
    string,
    { id: string; repoId: string; path: string; runtimeOwnerEnvironmentId?: string }[]
  >
  folderWorkspaces: unknown[]
  repos: { id: string; path: string; runtimeOwnerEnvironmentId?: string }[]
  suppressPtyExit: ReturnType<typeof vi.fn>
  bumpWorktreeActivity: ReturnType<typeof vi.fn>
  setCacheTimerStartedAt: ReturnType<typeof vi.fn>
  retireAgentPaneAuthority: ReturnType<typeof vi.fn>
  clearTabLaunchAgent: ReturnType<typeof vi.fn>
  setRuntimePaneTitle: ReturnType<typeof vi.fn>
  clearRuntimePaneTitle: ReturnType<typeof vi.fn>
  markTerminalBell: ReturnType<typeof vi.fn>
  setTabLayout: (tabId: string, next: TerminalLayoutSnapshot) => void
  updateTabTitle: ReturnType<typeof vi.fn>
  clearTabPtyId: ReturnType<typeof createTerminalPtyReleaseActions>['clearTabPtyId']
}

function createHarness(overrides: Partial<HarnessState>): { get: () => HarnessState } {
  let current: HarnessState = {
    agentStatusByPaneKey: new Map(),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {},
    lastKnownRelayPtyIdByTabId: {},
    deferredSshSessionIdsByTabId: {},
    pendingReconnectPtyIdByTabId: {},
    pendingPtyShutdownIds: {},
    suppressedPtyExitIds: {},
    pendingPaneAccountRestarts: {},
    codexRestartNoticeByPtyId: {},
    runtimePaneTitlesByTabId: {},
    settings: null,
    worktreesByRepo: {
      'repo-1': [{ id: 'wt-local', repoId: 'repo-1', path: '/repo' }]
    },
    folderWorkspaces: [],
    repos: [{ id: 'repo-1', path: '/repo' }],
    suppressPtyExit: vi.fn((ptyId: string) => {
      current = {
        ...current,
        suppressedPtyExitIds: { ...current.suppressedPtyExitIds, [ptyId]: true }
      }
    }),
    bumpWorktreeActivity: vi.fn(),
    setCacheTimerStartedAt: vi.fn(),
    retireAgentPaneAuthority: vi.fn(),
    clearTabLaunchAgent: vi.fn(),
    setRuntimePaneTitle: vi.fn(),
    clearRuntimePaneTitle: vi.fn(),
    markTerminalBell: vi.fn(),
    setTabLayout: (tabId, next) => {
      current = {
        ...current,
        terminalLayoutsByTabId: { ...current.terminalLayoutsByTabId, [tabId]: next }
      }
    },
    updateTabTitle: vi.fn(),
    clearTabPtyId: () => {},
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness contains every slice field clearTabPtyId reads and writes.
  const set = ((updater: unknown) => {
    const patch = typeof updater === 'function' ? updater(current) : updater
    current = { ...current, ...patch }
  }) as unknown as AppStoreSet
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness contains every slice field clearTabPtyId reads.
  const get = (() => current) as unknown as AppStoreGet
  current.clearTabPtyId = createTerminalPtyReleaseActions(set, get).clearTabPtyId
  getStoreState.mockImplementation(() => current)
  return { get: () => current }
}

function makeMatchedStatus(worktreeId: string, tabId: string, leafId: string, sessionId: string) {
  const paneKey = makePaneKey(tabId, leafId)
  return [
    paneKey,
    {
      paneKey,
      worktreeId,
      tabId,
      agentType: 'codex',
      providerSession: { key: 'session_id', id: sessionId }
    }
  ] as const
}

afterEach(() => {
  disposeAllParkedTerminalWatchers()
  for (const tabId of capturedPanesByTabId.keys()) {
    capturedPanesByTabId.delete(tabId)
  }
  closeTerminalTab.mockReset()
  commitTerminalSurfaceClose.mockReset()
  getStoreState.mockReset()
  resolveStructuredAgentSessionOwner.mockReset()
  startTerminalTabProviderRetirement.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('closeUnmountedTerminalSplitPane invariants', () => {
  it('tears down a shared PTY once on the last closing pane, unless an earlier tab retained it during pending shutdown', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession()
    const sharedPtyId = 'pty-both-closing'
    const lifetime = admitTerminalNoticeLifetime(sharedPtyId, { fresh: true })
    const harness = createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-local', 'tab-1', LEAF_B, session.sessionId),
        makeMatchedStatus('wt-local', 'tab-2', LEAF_D, session.sessionId)
      ]),
      tabsByWorktree: {
        'wt-local': [
          { id: 'tab-1', ptyId: 'pty-keep-1' },
          { id: 'tab-2', ptyId: 'pty-keep-2' }
        ]
      },
      ptyIdsByTabId: {
        'tab-1': ['pty-keep-1', sharedPtyId],
        'tab-2': ['pty-keep-2', sharedPtyId]
      },
      terminalLayoutsByTabId: {
        'tab-1': makeSplitLayout(LEAF_A, 'pty-keep-1', LEAF_B, sharedPtyId),
        'tab-2': makeSplitLayout(LEAF_C, 'pty-keep-2', LEAF_D, sharedPtyId)
      },
      pendingPaneAccountRestarts: { [sharedPtyId]: 'codex' }
    })

    try {
      expect(closeAiVaultSessionTabs(session)).toBe(2)

      const after = harness.get()
      expect(startTerminalTabProviderRetirement).toHaveBeenCalledTimes(1)
      expect(startTerminalTabProviderRetirement.mock.calls[0][0].retirementPlan).toMatchObject({
        tabId: 'tab-2',
        localOrSshPtyIds: [sharedPtyId]
      })
      expect(lifetime.retired).toBe(true)
      expect(after.ptyIdsByTabId['tab-1']).toEqual(['pty-keep-1'])
      expect(after.ptyIdsByTabId['tab-2']).toEqual(['pty-keep-2'])
      expect(after.pendingPaneAccountRestarts[sharedPtyId]).toBeUndefined()
    } finally {
      retireTerminalNoticeLifetime(lifetime)
    }

    // When pendingPtyShutdownIds refuses clearTabPtyId on tab-1, tab-1 retains ownership so tab-2 does not double-retire.
    startTerminalTabProviderRetirement.mockReset()
    const pendingPtyId = 'pty-shutdown-pending'
    const pendingLifetime = admitTerminalNoticeLifetime(pendingPtyId, { fresh: true })
    createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-local', 'tab-1', LEAF_B, session.sessionId),
        makeMatchedStatus('wt-local', 'tab-2', LEAF_D, session.sessionId)
      ]),
      tabsByWorktree: {
        'wt-local': [
          { id: 'tab-1', ptyId: 'pty-keep-1' },
          { id: 'tab-2', ptyId: 'pty-keep-2' }
        ]
      },
      ptyIdsByTabId: {
        'tab-1': ['pty-keep-1', pendingPtyId],
        'tab-2': ['pty-keep-2', pendingPtyId]
      },
      terminalLayoutsByTabId: {
        'tab-1': makeSplitLayout(LEAF_A, 'pty-keep-1', LEAF_B, pendingPtyId),
        'tab-2': makeSplitLayout(LEAF_C, 'pty-keep-2', LEAF_D, pendingPtyId)
      },
      pendingPtyShutdownIds: { [pendingPtyId]: true }
    })

    try {
      expect(closeAiVaultSessionTabs(session)).toBe(2)
      expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
      expect(pendingLifetime.retired).toBe(false)
    } finally {
      retireTerminalNoticeLifetime(pendingLifetime)
    }
  })
})

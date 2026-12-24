import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import {
  capturedPanesByTabId,
  disposeAllParkedTerminalWatchers,
  parkedWatchersByTabId,
  retainParkedWatcherPty
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { startParkedTerminalByteWatcher } from '@/components/terminal-pane/parking/output-watchers/parked-terminal-byte-watcher'
import { dispatchTerminalSideEffectBatch } from '@/components/terminal-pane/pty-transport/output/terminal-side-effect-facts-handler'
import { ptyDataSidecars } from '@/components/terminal-pane/pty-transport/shutdown/pty-shutdown-data-suspension'
import {
  admitTerminalNoticeLifetime,
  admitTerminalNoticeStart,
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/components/terminal-pane/provider-notices/terminal-notice-lifetime'
import {
  bindTerminalScrollIntentKey,
  markTerminalPinnedViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import {
  readKeyedTerminalScrollIntent,
  readKeyedTerminalScrollIntentBinding,
  releaseTerminalScrollIntentKey
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent-key-store'
import { createTerminalPtyReleaseActions } from '@/store/terminals/pty/terminal-pty-release'
import type { TerminalStoreGet, TerminalStoreSet } from '@/store/terminals/terminal-state'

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

function makeLeafLayout(leafId: string, ptyId: string): TerminalLayoutSnapshot {
  return {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { [leafId]: ptyId }
  }
}

const REMOTE_WORKSPACE_STATE = {
  worktreesByRepo: {
    'repo-r': [
      {
        id: 'wt-remote',
        repoId: 'repo-r',
        path: '/remote/repo',
        runtimeOwnerEnvironmentId: 'env-1'
      }
    ]
  },
  repos: [{ id: 'repo-r', path: '/remote/repo', runtimeOwnerEnvironmentId: 'env-1' }]
}

const SAMPLE_RESTART_NOTICE = {
  previousAccountLabel: 'a@example.com',
  nextAccountLabel: 'b@example.com',
  dismissed: false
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

function registerWatcher(
  tabId: string,
  worktreeId: string,
  tabPtyId: string,
  entries: [string, number][]
): Map<string, ReturnType<typeof vi.fn>> {
  const spies = new Map<string, ReturnType<typeof vi.fn>>()
  const paneIdByPtyId = new Map<string, number>()
  const disposersByPtyId = new Map<string, () => void>()
  for (const [ptyId, paneId] of entries) {
    const spy = vi.fn()
    const release = retainParkedWatcherPty(tabId, ptyId)
    paneIdByPtyId.set(ptyId, paneId)
    disposersByPtyId.set(ptyId, () => {
      release()
      spy()
    })
    spies.set(ptyId, spy)
  }
  parkedWatchersByTabId.set(tabId, { worktreeId, tabPtyId, paneIdByPtyId, disposersByPtyId })
  return spies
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
  setTerminalProgress: ReturnType<typeof vi.fn>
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
    setTerminalProgress: vi.fn(),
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
  }) as unknown as TerminalStoreSet
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness contains every slice field clearTabPtyId reads.
  const get = (() => current) as unknown as TerminalStoreGet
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
  it('releases scroll-intent keys for deleted parked leaves while preserving surviving siblings (STA-21391)', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession()
    const makeTerminal = () => ({
      buffer: { active: { type: 'normal' as const, viewportY: 12, baseY: 40 } }
    })
    const keepTerminal = makeTerminal()
    const deleteTerminal = makeTerminal()
    bindTerminalScrollIntentKey(keepTerminal, LEAF_A)
    markTerminalPinnedViewport(keepTerminal)
    bindTerminalScrollIntentKey(deleteTerminal, LEAF_B)
    markTerminalPinnedViewport(deleteTerminal)
    capturedPanesByTabId.set('tab-split', {
      worktreeId: 'wt-local',
      panes: [
        { ptyId: 'pty-keep', paneId: 1, leafId: LEAF_A, drivesTabTitle: true },
        { ptyId: 'pty-delete', paneId: 2, leafId: LEAF_B, drivesTabTitle: false }
      ]
    })
    createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-local', 'tab-split', LEAF_B, session.sessionId)
      ]),
      tabsByWorktree: { 'wt-local': [{ id: 'tab-split', ptyId: 'pty-keep' }] },
      ptyIdsByTabId: { 'tab-split': ['pty-keep', 'pty-delete'] },
      terminalLayoutsByTabId: {
        'tab-split': makeSplitLayout(LEAF_A, 'pty-keep', LEAF_B, 'pty-delete')
      }
    })

    try {
      expect(readKeyedTerminalScrollIntent(LEAF_B)).toBeDefined()
      expect(readKeyedTerminalScrollIntentBinding(LEAF_B)).toBeDefined()

      expect(closeAiVaultSessionTabs(session)).toBe(1)

      expect(readKeyedTerminalScrollIntent(LEAF_B)).toBeUndefined()
      expect(readKeyedTerminalScrollIntentBinding(LEAF_B)).toBeUndefined()
      expect(readKeyedTerminalScrollIntent(LEAF_A)).toBeDefined()
      expect(readKeyedTerminalScrollIntentBinding(LEAF_A)).toBeDefined()
      expect(capturedPanesByTabId.get('tab-split')?.panes.map((pane) => pane.leafId)).toEqual([
        LEAF_A
      ])
    } finally {
      releaseTerminalScrollIntentKey(LEAF_A)
      releaseTerminalScrollIntentKey(LEAF_B)
    }
  })

  it('preserves shared PTY notice lifetime, restart records, and surviving tab watcher when another tab owns the PTY (STA-21392)', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession()
    const sharedPtyId = 'pty-shared'
    const lifetime = admitTerminalNoticeLifetime(sharedPtyId, { fresh: true })
    lifetime.dismissed.add('codex-shared-server')
    admitTerminalNoticeStart(lifetime, makePaneKey('tab-other', LEAF_C), 1)
    capturedPanesByTabId.set('tab-split', {
      worktreeId: 'wt-local',
      panes: [
        { ptyId: 'pty-keep', paneId: 1, leafId: LEAF_A, drivesTabTitle: true },
        {
          ptyId: sharedPtyId,
          paneId: 2,
          leafId: LEAF_B,
          drivesTabTitle: false,
          noticeLifetime: lifetime
        }
      ]
    })
    const closingWatchers = registerWatcher('tab-split', 'wt-local', 'pty-keep', [[sharedPtyId, 2]])
    const survivingWatchers = registerWatcher('tab-other', 'wt-local', sharedPtyId, [
      [sharedPtyId, 1]
    ])
    const harness = createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-local', 'tab-split', LEAF_B, session.sessionId)
      ]),
      tabsByWorktree: {
        'wt-local': [
          { id: 'tab-split', ptyId: 'pty-keep' },
          { id: 'tab-other', ptyId: sharedPtyId }
        ]
      },
      ptyIdsByTabId: {
        'tab-split': ['pty-keep', sharedPtyId],
        'tab-other': [sharedPtyId]
      },
      terminalLayoutsByTabId: {
        'tab-split': makeSplitLayout(LEAF_A, 'pty-keep', LEAF_B, sharedPtyId),
        'tab-other': {
          root: { type: 'leaf', leafId: LEAF_C },
          activeLeafId: LEAF_C,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_C]: sharedPtyId }
        }
      },
      pendingPaneAccountRestarts: { [sharedPtyId]: 'codex' },
      codexRestartNoticeByPtyId: {
        [sharedPtyId]: {
          previousAccountLabel: 'a@example.com',
          nextAccountLabel: 'b@example.com',
          dismissed: false
        }
      }
    })

    try {
      expect(closeAiVaultSessionTabs(session)).toBe(1)

      const after = harness.get()
      expect(after.suppressPtyExit).not.toHaveBeenCalled()
      expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
      expect(after.bumpWorktreeActivity).not.toHaveBeenCalled()
      expect(lifetime.retired).toBe(false)
      expect(lifetime.dismissed.has('codex-shared-server')).toBe(true)
      expect(lifetime.start).toMatchObject({
        paneKey: makePaneKey('tab-other', LEAF_C),
        generation: 1
      })
      expect(getTerminalNoticeLifetime(sharedPtyId)).toBe(lifetime)
      expect(closingWatchers.get(sharedPtyId)).toHaveBeenCalledTimes(1)
      expect(survivingWatchers.get(sharedPtyId)).not.toHaveBeenCalled()
      expect(after.ptyIdsByTabId['tab-split']).toEqual(['pty-keep'])
      expect(after.pendingPaneAccountRestarts[sharedPtyId]).toBe('codex')
      expect(after.codexRestartNoticeByPtyId[sharedPtyId]).toBeDefined()
    } finally {
      retireTerminalNoticeLifetime(lifetime)
    }
  })

  it('retires closed raw-alias notice and restart records while preserving canonical sibling state (STA-21392, STA-21495)', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue('runtime:env-1')
    const session = makeSession({ executionHostId: 'runtime:env-1' })
    const scopedPtyId = 'remote:env-1@@term-shared'
    const legacyAliasPtyId = 'remote:term-shared'
    const scopedLifetime = admitTerminalNoticeLifetime(scopedPtyId, { fresh: true })
    scopedLifetime.dismissed.add('codex-shared-server')
    const legacyLifetime = admitTerminalNoticeLifetime(legacyAliasPtyId, { fresh: true })
    legacyLifetime.dismissed.add('codex-shared-server')
    const watchers = registerWatcher('tab-remote-split', 'wt-remote', scopedPtyId, [
      [scopedPtyId, 1],
      [legacyAliasPtyId, 2]
    ])
    const harness = createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-remote', 'tab-remote-split', LEAF_B, session.sessionId)
      ]),
      tabsByWorktree: { 'wt-remote': [{ id: 'tab-remote-split', ptyId: scopedPtyId }] },
      ptyIdsByTabId: { 'tab-remote-split': [scopedPtyId, legacyAliasPtyId] },
      terminalLayoutsByTabId: {
        'tab-remote-split': makeSplitLayout(LEAF_A, scopedPtyId, LEAF_B, legacyAliasPtyId)
      },
      pendingPaneAccountRestarts: { [scopedPtyId]: 'codex', [legacyAliasPtyId]: 'codex' },
      codexRestartNoticeByPtyId: {
        [scopedPtyId]: SAMPLE_RESTART_NOTICE,
        [legacyAliasPtyId]: SAMPLE_RESTART_NOTICE
      },
      ...REMOTE_WORKSPACE_STATE
    })

    try {
      expect(closeAiVaultSessionTabs(session)).toBe(1)

      const after = harness.get()
      expect(after.suppressPtyExit).not.toHaveBeenCalled()
      expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
      expect(after.bumpWorktreeActivity).not.toHaveBeenCalled()
      expect(watchers.get(legacyAliasPtyId)).toHaveBeenCalledTimes(1)
      expect(watchers.get(scopedPtyId)).not.toHaveBeenCalled()
      expect(legacyLifetime.retired).toBe(true)
      expect(getTerminalNoticeLifetime(legacyAliasPtyId)).toBeUndefined()
      expect(after.pendingPaneAccountRestarts[legacyAliasPtyId]).toBeUndefined()
      expect(after.codexRestartNoticeByPtyId[legacyAliasPtyId]).toBeUndefined()
      expect(scopedLifetime.retired).toBe(false)
      expect(getTerminalNoticeLifetime(scopedPtyId)).toBe(scopedLifetime)
      expect(after.pendingPaneAccountRestarts[scopedPtyId]).toBe('codex')
      expect(after.codexRestartNoticeByPtyId[scopedPtyId]).toBeDefined()
      expect(after.ptyIdsByTabId['tab-remote-split']).toEqual([scopedPtyId])
      expect(after.terminalLayoutsByTabId['tab-remote-split']).toMatchObject({
        root: { type: 'leaf', leafId: LEAF_A },
        ptyIdsByLeafId: { [LEAF_A]: scopedPtyId }
      })
    } finally {
      retireTerminalNoticeLifetime(scopedLifetime)
      retireTerminalNoticeLifetime(legacyLifetime)
    }
  })

  it('retires raw-alias notice lifetime and restart records when another surviving tab owns only the canonical scoped spelling (STA-21495)', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue('runtime:env-1')
    const session = makeSession({ executionHostId: 'runtime:env-1' })
    const ptyKeep = 'remote:env-1@@term-keep'
    const scopedPtyId = 'remote:env-1@@term-shared'
    const rawAliasPtyId = 'remote:term-shared'
    const scopedLifetime = admitTerminalNoticeLifetime(scopedPtyId, { fresh: true })
    scopedLifetime.dismissed.add('codex-shared-server')
    const rawLifetime = admitTerminalNoticeLifetime(rawAliasPtyId, { fresh: true })
    rawLifetime.dismissed.add('codex-shared-server')
    capturedPanesByTabId.set('tab-split', {
      worktreeId: 'wt-remote',
      panes: [
        { ptyId: ptyKeep, paneId: 1, leafId: LEAF_A, drivesTabTitle: true },
        {
          ptyId: rawAliasPtyId,
          paneId: 2,
          leafId: LEAF_B,
          drivesTabTitle: false,
          noticeLifetime: rawLifetime
        }
      ]
    })
    const closingWatchers = registerWatcher('tab-split', 'wt-remote', ptyKeep, [[rawAliasPtyId, 2]])
    const survivingWatchers = registerWatcher('tab-other', 'wt-remote', scopedPtyId, [
      [scopedPtyId, 1]
    ])
    const harness = createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-remote', 'tab-split', LEAF_B, session.sessionId)
      ]),
      tabsByWorktree: {
        'wt-remote': [
          { id: 'tab-split', ptyId: ptyKeep },
          { id: 'tab-other', ptyId: scopedPtyId }
        ]
      },
      ptyIdsByTabId: { 'tab-split': [ptyKeep, rawAliasPtyId], 'tab-other': [scopedPtyId] },
      terminalLayoutsByTabId: {
        'tab-split': makeSplitLayout(LEAF_A, ptyKeep, LEAF_B, rawAliasPtyId),
        'tab-other': makeLeafLayout(LEAF_C, scopedPtyId)
      },
      pendingPaneAccountRestarts: { [rawAliasPtyId]: 'codex', [scopedPtyId]: 'codex' },
      codexRestartNoticeByPtyId: {
        [rawAliasPtyId]: SAMPLE_RESTART_NOTICE,
        [scopedPtyId]: SAMPLE_RESTART_NOTICE
      },
      ...REMOTE_WORKSPACE_STATE
    })

    try {
      expect(closeAiVaultSessionTabs(session)).toBe(1)

      const after = harness.get()
      expect(after.suppressPtyExit).not.toHaveBeenCalled()
      expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
      expect(after.bumpWorktreeActivity).not.toHaveBeenCalled()
      expect(closingWatchers.get(rawAliasPtyId)).toHaveBeenCalledTimes(1)
      expect(survivingWatchers.get(scopedPtyId)).not.toHaveBeenCalled()
      expect(rawLifetime.retired).toBe(true)
      expect(getTerminalNoticeLifetime(rawAliasPtyId)).toBeUndefined()
      expect(after.pendingPaneAccountRestarts[rawAliasPtyId]).toBeUndefined()
      expect(after.codexRestartNoticeByPtyId[rawAliasPtyId]).toBeUndefined()
      expect(scopedLifetime.retired).toBe(false)
      expect(getTerminalNoticeLifetime(scopedPtyId)).toBe(scopedLifetime)
      expect(after.pendingPaneAccountRestarts[scopedPtyId]).toBe('codex')
      expect(after.codexRestartNoticeByPtyId[scopedPtyId]).toBeDefined()
      expect(after.ptyIdsByTabId['tab-split']).toEqual([ptyKeep])
      expect(after.ptyIdsByTabId['tab-other']).toEqual([scopedPtyId])
    } finally {
      retireTerminalNoticeLifetime(scopedLifetime)
      retireTerminalNoticeLifetime(rawLifetime)
    }
  })

  it('hands off the active parked fact and byte watcher to an earlier surviving parked tab when a later split sharing the PTY closes (STA-21496)', () => {
    const setHiddenRendererPty = vi.fn()
    vi.stubGlobal('window', {
      api: {
        pty: {
          onData: () => () => {},
          onReplay: () => () => {},
          onExit: () => () => {},
          setHiddenRendererPty,
          getSideEffectSnapshot: vi.fn().mockResolvedValue(null)
        }
      }
    })
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession()

    const setupSharedParkedPair = (
      sharedPtyId: string,
      settings: HarnessState['settings'] = null
    ) => {
      const harness = createHarness({
        settings,
        agentStatusByPaneKey: new Map([
          makeMatchedStatus('wt-local', 'tab-split', LEAF_B, session.sessionId)
        ]),
        tabsByWorktree: {
          'wt-local': [
            { id: 'tab-other', ptyId: sharedPtyId },
            { id: 'tab-split', ptyId: 'pty-keep' }
          ]
        },
        ptyIdsByTabId: { 'tab-other': [sharedPtyId], 'tab-split': ['pty-keep', sharedPtyId] },
        terminalLayoutsByTabId: {
          'tab-other': makeLeafLayout(LEAF_C, sharedPtyId),
          'tab-split': makeSplitLayout(LEAF_A, 'pty-keep', LEAF_B, sharedPtyId)
        }
      })
      for (const tab of [
        { tabId: 'tab-other', tabPtyId: sharedPtyId, leafId: LEAF_C, paneId: 1, drives: true },
        { tabId: 'tab-split', tabPtyId: 'pty-keep', leafId: LEAF_B, paneId: 2, drives: false }
      ]) {
        const disposeByteWatcher = startParkedTerminalByteWatcher({
          ptyId: sharedPtyId,
          tabId: tab.tabId,
          worktreeId: 'wt-local',
          leafId: tab.leafId,
          paneId: tab.paneId,
          drivesTabTitle: tab.drives
        })
        const release = retainParkedWatcherPty(tab.tabId, sharedPtyId)
        parkedWatchersByTabId.set(tab.tabId, {
          worktreeId: 'wt-local',
          tabPtyId: tab.tabPtyId,
          paneIdByPtyId: new Map([[sharedPtyId, tab.paneId]]),
          disposersByPtyId: new Map([
            [
              sharedPtyId,
              () => {
                release()
                disposeByteWatcher()
              }
            ]
          ])
        })
      }
      return harness
    }

    // Fact-authority mode: earlier parked tab regains fact consumer on split close without hidden-gate IPC bounce.
    const factPtyId = 'pty-shared-fact-watcher'
    const factHarness = setupSharedParkedPair(factPtyId)
    expect(factHarness.get().setTerminalProgress).toHaveBeenCalledWith(
      makePaneKey('tab-other', LEAF_C),
      null
    )
    expect(closeAiVaultSessionTabs(session)).toBe(1)
    expect(setHiddenRendererPty).toHaveBeenCalledTimes(1)
    expect(setHiddenRendererPty).toHaveBeenCalledWith(factPtyId, true)

    dispatchTerminalSideEffectBatch({
      ptyId: factPtyId,
      seq: 1,
      facts: [
        {
          kind: 'title',
          normalizedTitle: 'Surviving fact title',
          rawTitle: 'Surviving fact title'
        },
        { kind: 'bell' }
      ]
    })
    expect(factHarness.get().setRuntimePaneTitle).toHaveBeenCalledWith(
      'tab-other',
      1,
      'Surviving fact title',
      { alsoTabTitle: true, rawTitle: 'Surviving fact title' }
    )
    expect(factHarness.get().markTerminalBell).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-local',
        tabId: 'tab-other',
        paneKey: makePaneKey('tab-other', LEAF_C)
      })
    )
    disposeAllParkedTerminalWatchers()
    expect(factHarness.get().clearRuntimePaneTitle).toHaveBeenCalledWith('tab-other', 1)
    expect(setHiddenRendererPty).toHaveBeenLastCalledWith(factPtyId, false)

    // Byte-parser mode: earlier parked tab regains live byte subscription on split close.
    const bytePtyId = 'pty-shared-byte-watcher'
    const byteHarness = setupSharedParkedPair(bytePtyId, { terminalMainSideEffectAuthority: false })
    expect(closeAiVaultSessionTabs(session)).toBe(1)

    vi.useFakeTimers()
    const sidecars = ptyDataSidecars.get(bytePtyId)
    expect(sidecars?.size).toBe(1)
    for (const watcher of sidecars ?? []) {
      watcher('\x1b]0;Surviving byte title\x07\x07')
    }
    vi.advanceTimersByTime(0)
    expect(byteHarness.get().setRuntimePaneTitle).toHaveBeenCalledWith(
      'tab-other',
      1,
      'Surviving byte title',
      { alsoTabTitle: true, rawTitle: 'Surviving byte title' }
    )
    expect(byteHarness.get().markTerminalBell).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-local',
        tabId: 'tab-other',
        paneKey: makePaneKey('tab-other', LEAF_C)
      })
    )

    // Same-tab re-registration replaces the stale watcher permanently rather than resurrecting it on dispose.
    const sameTabPtyId = 'pty-same-tab-repark'
    const opts = {
      ptyId: sameTabPtyId,
      tabId: 'tab-other',
      worktreeId: 'wt-local',
      leafId: LEAF_C,
      paneId: 1,
      drivesTabTitle: true
    }
    const staleDispose = startParkedTerminalByteWatcher(opts)
    const currentDispose = startParkedTerminalByteWatcher(opts)
    staleDispose()
    expect(ptyDataSidecars.get(sameTabPtyId)?.size).toBe(1)
    currentDispose()
    expect(ptyDataSidecars.get(sameTabPtyId)).toBeUndefined()
  })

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

  it('disposes parked watchers for unowned unroutable PTYs even when provider teardown is skipped (STA-21392)', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue('runtime:env-1')
    const session = makeSession({ executionHostId: 'runtime:env-1' })
    const ptyKeep = 'remote:env-1@@term-keep'
    const unroutableWakeHintPtyId = 'wake-hint-local-id'
    const lifetime = admitTerminalNoticeLifetime(unroutableWakeHintPtyId, { fresh: true })
    const watchers = registerWatcher('tab-remote-split', 'wt-remote', ptyKeep, [
      [unroutableWakeHintPtyId, 2]
    ])
    const harness = createHarness({
      agentStatusByPaneKey: new Map([
        makeMatchedStatus('wt-remote', 'tab-remote-split', LEAF_B, session.sessionId)
      ]),
      tabsByWorktree: { 'wt-remote': [{ id: 'tab-remote-split', ptyId: ptyKeep }] },
      ptyIdsByTabId: { 'tab-remote-split': [ptyKeep, unroutableWakeHintPtyId] },
      terminalLayoutsByTabId: {
        'tab-remote-split': makeSplitLayout(LEAF_A, ptyKeep, LEAF_B, unroutableWakeHintPtyId)
      },
      worktreesByRepo: {
        'repo-r': [
          {
            id: 'wt-remote',
            repoId: 'repo-r',
            path: '/remote/repo',
            runtimeOwnerEnvironmentId: 'env-1'
          }
        ]
      },
      repos: [{ id: 'repo-r', path: '/remote/repo', runtimeOwnerEnvironmentId: 'env-1' }]
    })

    expect(closeAiVaultSessionTabs(session)).toBe(1)

    const after = harness.get()
    expect(after.suppressPtyExit).not.toHaveBeenCalled()
    expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
    expect(watchers.get(unroutableWakeHintPtyId)).toHaveBeenCalledTimes(1)
    expect(lifetime.retired).toBe(true)
    expect(after.ptyIdsByTabId['tab-remote-split']).toEqual([ptyKeep])
  })
})

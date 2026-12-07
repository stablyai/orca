import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  applyWorkspaceSessionEntriesPatch,
  storedDifferently,
  type WorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatchResult
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { windowViewPatchForMain } from '../../../../../main/persistence/window-save-view'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipView
} from '../../../../../shared/window-ownership/window-claims'
import {
  getActiveSidebarWorkspaceId,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import * as hostSplit from './workspace-session-host-split'
import * as sessionPatch from './workspace-session-patch'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import {
  ALL_HOSTS,
  RUNTIME_HOSTS,
  seedMainPartitionsFromStore,
  seedMultiPartitionFleet,
  setWindowOwnership,
  SSH_HOSTS
} from './main-owned-session-write-dedup.test-fixture'

const SECONDARY_STRIPPED_FIELDS: ReadonlySet<string> = new Set([
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId',
  'activeConnectionIdsAtShutdown',
  'remoteSessionIdsByTabId',
  'sleepingAgentSessionsByPaneKey'
])

function fenceForHarness(
  args: WorkspaceSessionEntriesPatch,
  view: WindowViewRecord | undefined,
  target: ExecutionHostId,
  senderWindowKey: string,
  ownedByWindow: ReadonlyMap<string, string> | undefined,
  windowViews: Map<string, WindowOwnershipView>
) {
  if (senderWindowKey === MAIN_WINDOW_KEY) {
    return { fencedArgs: args, fencedView: view }
  }
  const fields = { ...args.fields }
  const hasWs =
    Object.hasOwn(fields, 'activeWorkspaceKey') ||
    Object.hasOwn(fields, 'activeWorktreeId') ||
    Object.hasOwn(fields, 'activeWorkspaceExecutionHostId')
  const prev = windowViews.get(senderWindowKey) ?? { activeWorkspace: null, activeRepoId: null }
  if (hasWs || Object.hasOwn(fields, 'activeRepoId')) {
    const wsKey = hasWs
      ? getActiveSidebarWorkspaceId(
          fields.activeWorkspaceKey ?? null,
          fields.activeWorktreeId ?? null
        )
      : null
    const hostId = normalizeExecutionHostId(fields.activeWorkspaceExecutionHostId) ?? target
    windowViews.set(senderWindowKey, {
      ...prev,
      ...(hasWs ? { activeWorkspace: wsKey ? { hostId, workspaceKey: wsKey } : null } : {}),
      ...(Object.hasOwn(fields, 'activeRepoId')
        ? { activeRepoId: fields.activeRepoId ?? null }
        : {})
    })
  }
  for (const key of SECONDARY_STRIPPED_FIELDS) {
    Reflect.deleteProperty(fields, key)
  }
  const owns = (ws: string) =>
    (ownedByWindow?.get(workspaceIdentityOf(target, ws)) ?? MAIN_WINDOW_KEY) === senderWindowKey
  const fencedView = view ? { ...view, workspaces: view.workspaces.filter(owns) } : undefined
  return { fencedArgs: { fields, entries: args.entries }, fencedView }
}

function createMainHarness(options: {
  senderWindowKey: string
  ownedByWindow?: ReadonlyMap<string, string>
}) {
  const partitions = new Map<ExecutionHostId, WorkspaceSessionState>()
  const windowViews = new Map<string, WindowOwnershipView>()
  const faults = new Map<ExecutionHostId, 'skip' | 'reject'>()
  const hostsCalled: ExecutionHostId[] = []
  const stats = {
    totalCalls: 0,
    appliedCalls: 0,
    unchangedCalls: 0,
    skippedCalls: 0,
    hostsCalled
  }
  const getPartition = (hostId: ExecutionHostId): WorkspaceSessionState => {
    let state = partitions.get(hostId)
    if (!state) {
      state = getDefaultWorkspaceSession()
      partitions.set(hostId, state)
    }
    return state
  }
  const mergeNormalized = (
    differ: ReturnType<typeof storedDifferently>,
    unkept: Record<string, string[]> | undefined
  ) => {
    const normalizedEntries: Record<string, string[]> = { ...differ.entries }
    for (const [field, keys] of Object.entries(unkept ?? {})) {
      normalizedEntries[field] = [...new Set([...(normalizedEntries[field] ?? []), ...keys])]
    }
    return {
      ...(differ.fields.length > 0 ? { normalizedFields: differ.fields } : {}),
      ...(Object.keys(normalizedEntries).length > 0 ? { normalizedEntries } : {})
    }
  }
  const api: SessionApi = {
    get: async (hostId = LOCAL_EXECUTION_HOST_ID) => getPartition(hostId),
    patch: async () => {
      throw new Error('expected patchEntries path')
    },
    patchEntries: async (
      args: WorkspaceSessionEntriesPatch,
      hostId?: ExecutionHostId,
      _relays?: unknown,
      view?: WindowViewRecord
    ): Promise<WorkspaceSessionEntriesPatchResult> => {
      const target = hostId ?? LOCAL_EXECUTION_HOST_ID
      stats.totalCalls += 1
      stats.hostsCalled.push(target)
      const fault = faults.get(target)
      if (fault) {
        faults.delete(target)
        if (fault === 'reject') {
          throw new Error(`injected reject on ${target}`)
        }
        stats.skippedCalls += 1
        return { status: 'skipped' }
      }
      const storedBefore = getPartition(target)
      const { fencedArgs, fencedView } = fenceForHarness(
        args,
        view,
        target,
        options.senderWindowKey,
        options.ownedByWindow,
        windowViews
      )
      const fullPatch = applyWorkspaceSessionEntriesPatch(storedBefore, fencedArgs)
      const { patch: save, unkept } = windowViewPatchForMain(
        storedBefore,
        fullPatch,
        target,
        fencedView
      )
      if (Object.keys(save).length === 0) {
        stats.unchangedCalls += 1
        return {
          status: 'unchanged',
          ...mergeNormalized(storedDifferently(storedBefore, fencedArgs), unkept)
        }
      }
      const next: WorkspaceSessionState = { ...storedBefore, ...save }
      partitions.set(target, next)
      stats.appliedCalls += 1
      return { status: 'applied', ...mergeNormalized(storedDifferently(next, fencedArgs), unkept) }
    }
  }
  return {
    api,
    partitions,
    stats,
    windowViews,
    resetStats: () => {
      stats.totalCalls = 0
      stats.appliedCalls = 0
      stats.unchangedCalls = 0
      stats.skippedCalls = 0
      stats.hostsCalled.length = 0
    },
    faultNextHost: (hostId: ExecutionHostId, fault: 'skip' | 'reject') => {
      faults.set(hostId, fault)
    }
  }
}

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const DEBOUNCE_MS = 150

describe('main-owned session writes: keyed path, unchanged dedup, and all window kinds', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    setWindowOwnership(null)
    forgetWindowLayoutCopies()
    vi.useRealTimers()
  })

  it('main window at 3,920 worktrees x 8 partitions: keyed titles avoid splits and skip untouched partitions, unchanged layout frames send 0 IPCs', async () => {
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    const store = createTestStore()
    const main = createMainHarness({ senderWindowKey: MAIN_WINDOW_KEY })
    const { sampleWorktreeByHost } = seedMultiPartitionFleet(store, 490)
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      main.resetStats()

      const splitSpy = vi.spyOn(hostSplit, 'splitWorkspaceSessionByHost')
      const patchBuildSpy = vi.spyOn(sessionPatch, 'buildWorkspaceSessionPatch')

      // 1. Local title updates: keyed path -> 1 IPC/update to local only, 0 splits, 0 unchanged.
      const localWt = sampleWorktreeByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
      const titles = [
        'Claude Code — Local 0',
        'Codex — Local 1',
        'Claude Code — Local 2',
        'Codex — Local 3',
        'Claude Code — Local 4',
        'Codex — Local 5',
        'Claude Code — Local 6',
        'Codex — Local 7',
        'Claude Code — Local 8',
        'Codex — Local 9'
      ]
      for (const title of titles) {
        store.getState().updateTabTitle('tab-0-0-a', title)
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      }
      expect(main.stats.totalCalls).toBe(10)
      expect(main.stats.appliedCalls).toBe(10)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()
      expect(patchBuildSpy).not.toHaveBeenCalled()
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[localWt]?.[0]?.title
      ).toBe('Codex — Local 9')

      // 2. SSH partition title update: keyed path -> 1 IPC to ssh:ssh-1 only, 0 splits.
      main.resetStats()
      splitSpy.mockClear()
      const sshHost = SSH_HOSTS[0]!
      const sshWt = sampleWorktreeByHost.get(sshHost)![0]!
      store.getState().updateTabTitle('tab-1-0-a', 'Claude Code — SSH Renamed')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([sshHost])
      expect(splitSpy).not.toHaveBeenCalled()
      expect(main.partitions.get(sshHost)?.tabsByWorktree[sshWt]?.[0]?.title).toBe(
        'Claude Code — SSH Renamed'
      )

      // 3. Runtime (paired server) partition title update: keyed path -> 1 IPC to runtime:rt-1 only.
      main.resetStats()
      splitSpy.mockClear()
      const rtHost = RUNTIME_HOSTS[0]!
      const rtWt = sampleWorktreeByHost.get(rtHost)![0]!
      store.getState().updateTabTitle('tab-6-0-a', 'Claude Code — Runtime Renamed')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([rtHost])
      expect(splitSpy).not.toHaveBeenCalled()
      expect(main.partitions.get(rtHost)?.tabsByWorktree[rtWt]?.[0]?.title).toBe(
        'Claude Code — Runtime Renamed'
      )

      // 4. Whole-path tab group switch on local: 1 IPC to local only (0 IPCs to the 7 untouched hosts).
      main.resetStats()
      store.setState((s) => ({
        groupsByWorktree: {
          ...s.groupsByWorktree,
          [localWt]: [{ ...s.groupsByWorktree[localWt]![0]!, activeTabId: 'tab-0-0-b' }]
        }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabGroups?.[localWt]?.[0]?.activeTabId
      ).toBe('tab-0-0-b')

      // 5. Layout-only changes that do not alter WindowViewRecord send 0 IPCs.
      main.resetStats()
      store.setState((s) => ({
        layoutByWorktree: {
          ...s.layoutByWorktree,
          [localWt]: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.6,
            first: { type: 'leaf', groupId: 'group-0-0' },
            second: { type: 'leaf', groupId: 'group-0-0' }
          }
        }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      store.setState((s) => ({
        terminalLayoutsByTabId: {
          ...s.terminalLayoutsByTabId,
          'tab-0-0-a': {
            ...s.terminalLayoutsByTabId['tab-0-0-a']!,
            root: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.55,
              first: { type: 'leaf', leafId: 'leaf-tab-0-0-a' },
              second: { type: 'leaf', leafId: 'leaf-extra' }
            }
          }
        }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      store.setState({
        openFiles: [makeOpenFile({ id: 'clean-file-1', worktreeId: localWt, isDirty: false })]
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      store.setState({
        sleepingAgentSessionsByPaneKey: {
          'tab-0-0-a:leaf-tab-0-0-a': {
            paneKey: 'tab-0-0-a:leaf-tab-0-0-a',
            worktreeId: localWt,
            tabId: 'tab-0-0-a',
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'sess-1' },
            prompt: '',
            state: 'waiting',
            capturedAt: 100,
            updatedAt: 100
          }
        }
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(main.stats.unchangedCalls).toBe(0)

      // 5e: dirty open file draft still sends 1 IPC to local.
      const dirtyFile = makeOpenFile({ id: 'dirty-file-1', worktreeId: localWt, isDirty: true })
      const currentLocal = main.partitions.get(LOCAL_EXECUTION_HOST_ID)!
      main.partitions.set(LOCAL_EXECUTION_HOST_ID, {
        ...currentLocal,
        openFilesByWorktree: {
          ...currentLocal.openFilesByWorktree,
          [localWt]: [
            {
              filePath: dirtyFile.filePath,
              relativePath: dirtyFile.relativePath,
              worktreeId: dirtyFile.worktreeId,
              language: dirtyFile.language
            }
          ]
        }
      })
      store.setState({
        openFiles: [dirtyFile],
        editorDrafts: { 'dirty-file-1': 'unsaved changes' }
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.openFilesByWorktree?.[localWt]?.[0]
          ?.dirtyDraftContent
      ).toBe('unsaved changes')

      // 5f: visit-only change reaches main on its host only at steady state.
      store.setState({ lastVisitedAtByWorktreeId: { [localWt]: 100_000 } })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      main.resetStats()
      store.setState({ lastVisitedAtByWorktreeId: { [localWt]: 123_456 } })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.lastVisitedAtByWorktreeId?.[localWt]
      ).toBe(123_456)

      // 6. Fenced keyed title write stays pending and recovers on the next wake.
      main.resetStats()
      main.faultNextHost(LOCAL_EXECUTION_HOST_ID, 'skip')
      store.getState().updateTabTitle('tab-0-0-a', 'Claude Code — Fenced')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 3)
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[localWt]?.[0]?.title
      ).toBe('Codex — Local 9')
      store.getState().updateTabTitle('tab-0-0-b', 'Claude Code — Unfenced')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[localWt]?.[0]?.title
      ).toBe('Claude Code — Fenced')
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[localWt]?.[1]?.title
      ).toBe('Claude Code — Unfenced')
    } finally {
      stop()
    }
  })

  it('workspace pop-out window (8 partitions, 1 owned workspace): 0 unchanged IPCs on title, tab switch, and background ticks', async () => {
    const winKey = 'win-ws-8'
    setWindowOwnership({ windowKey: winKey, windowKind: 'workspace' })
    const ownedWt = 'repo-0::/wt-0-0'
    const ownedByWindow = new Map([[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ownedWt), winKey]])
    const store = createTestStore()
    const main = createMainHarness({ senderWindowKey: winKey, ownedByWindow })
    seedMultiPartitionFleet(store, 490, new Set([ownedWt]))
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      main.resetStats()
      const splitSpy = vi.spyOn(hostSplit, 'splitWorkspaceSessionByHost')

      store.getState().updateTabTitle('tab-0-0-a', 'Claude Code — Workspace Popout')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()
      expect(
        main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[ownedWt]?.[0]?.title
      ).toBe('Claude Code — Workspace Popout')

      // Discarded secondary-window ticks produce 0 IPCs and 0 splits.
      main.resetStats()
      splitSpy.mockClear()
      store.setState({ activeTabId: 'tab-0-0-b' })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      store.setState({
        sshConnectionStates: new Map([
          ['ssh-1', { targetId: 'ssh-1', status: 'disconnected', error: null, reconnectAttempt: 0 }]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      store.setState({
        sleepingAgentSessionsByPaneKey: {
          'tab-0-0-a:leaf-tab-0-0-a': {
            paneKey: 'tab-0-0-a:leaf-tab-0-0-a',
            worktreeId: ownedWt,
            tabId: 'tab-0-0-a',
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'sess-ws' },
            prompt: '',
            state: 'waiting',
            capturedAt: 200,
            updatedAt: 200
          }
        }
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()

      // Owned workspace tab switch sends 1 applied IPC to local only.
      main.resetStats()
      store.setState((s) => ({
        activeTabId: 'tab-0-0-b',
        activeTabIdByWorktree: { ...s.activeTabIdByWorktree, [ownedWt]: 'tab-0-0-b' }
      }))
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
    } finally {
      stop()
    }
  })

  it('project pop-out window on remote SSH host: keeps windowOwnership view updated without spamming other partitions', async () => {
    const winKey = 'win-proj-1'
    const sshHost = SSH_HOSTS[0]!
    const wt1 = 'repo-1::/wt-1-0'
    const wt2 = 'repo-1::/wt-1-1'
    setWindowOwnership({ windowKey: winKey, windowKind: 'project' })
    const ownedByWindow = new Map([
      [workspaceIdentityOf(sshHost, wt1), winKey],
      [workspaceIdentityOf(sshHost, wt2), winKey]
    ])
    const store = createTestStore()
    const main = createMainHarness({ senderWindowKey: winKey, ownedByWindow })
    seedMultiPartitionFleet(store, 60, new Set([wt1, wt2]))
    store.setState({
      activeRepoId: 'repo-1',
      activeWorktreeId: wt1,
      activeWorkspaceKey: worktreeWorkspaceKey(wt1),
      activeWorkspaceExecutionHostId: sshHost
    })
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.windowViews.get(winKey)?.activeWorkspace).toEqual({
        hostId: sshHost,
        workspaceKey: wt1
      })
      main.resetStats()

      store.getState().updateTabTitle('tab-1-0-a', 'Claude Code — Project Popout')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([sshHost])
      expect(main.partitions.get(sshHost)?.tabsByWorktree[wt1]?.[0]?.title).toBe(
        'Claude Code — Project Popout'
      )

      // Switching wt1 -> wt2 on the same SSH host preserves hostId = sshHost without touching other partitions.
      main.resetStats()
      store.setState({ activeWorktreeId: wt2, activeWorkspaceKey: worktreeWorkspaceKey(wt2) })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.windowViews.get(winKey)?.activeWorkspace).toEqual({
        hostId: sshHost,
        workspaceKey: wt2
      })
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])
    } finally {
      stop()
    }
  })

  it('bot pop-out window across local + SSH partitions: tracks active switches back and forth with 0 remote selection spam', async () => {
    const winKey = 'win-bot-1'
    const sshHost = SSH_HOSTS[0]!
    const localBot = 'repo-0::/wt-0-0'
    const sshBot = 'repo-1::/wt-1-0'
    setWindowOwnership({ windowKey: winKey, windowKind: 'bot' })
    const ownedByWindow = new Map([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, localBot), winKey],
      [workspaceIdentityOf(sshHost, sshBot), winKey]
    ])
    const store = createTestStore()
    const main = createMainHarness({ senderWindowKey: winKey, ownedByWindow })
    seedMultiPartitionFleet(store, 60, new Set([localBot, sshBot]))
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.windowViews.get(winKey)?.activeWorkspace).toEqual({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: localBot
      })

      main.resetStats()
      store.setState({
        activeWorktreeId: sshBot,
        activeWorkspaceKey: worktreeWorkspaceKey(sshBot),
        activeWorkspaceExecutionHostId: sshHost
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.windowViews.get(winKey)?.activeWorkspace).toEqual({
        hostId: sshHost,
        workspaceKey: sshBot
      })
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])

      main.resetStats()
      store.setState({
        activeWorktreeId: localBot,
        activeWorkspaceKey: worktreeWorkspaceKey(localBot),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.windowViews.get(winKey)?.activeWorkspace).toEqual({
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: localBot
      })
      expect(main.stats.hostsCalled).toEqual([LOCAL_EXECUTION_HOST_ID])

      main.resetStats()
      store.getState().updateTabTitle('tab-1-0-a', 'Claude Code — Bot Popout SSH')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(main.stats.hostsCalled).toEqual([sshHost])
    } finally {
      stop()
    }
  })

  it('tab pop-out window: skips discarded secondary global ticks and sends keyed titles to 1 partition', async () => {
    const winKey = 'win-tab-1'
    const ownedWt = 'repo-0::/wt-0-0'
    setWindowOwnership({ windowKey: winKey, windowKind: 'tab' })
    const ownedByWindow = new Map([[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ownedWt), winKey]])
    const store = createTestStore()
    const main = createMainHarness({ senderWindowKey: winKey, ownedByWindow })
    seedMultiPartitionFleet(store, 60, new Set([ownedWt]))
    seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

    const stop = subscribeWorkspaceSessionHostWrites({
      store,
      api: main.api,
      acknowledged: new AcknowledgedWorkspaceSessionEntries(),
      debounceMs: DEBOUNCE_MS
    })
    try {
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      main.resetStats()
      const splitSpy = vi.spyOn(hostSplit, 'splitWorkspaceSessionByHost')

      store.getState().updateTabTitle('tab-0-0-a', 'Claude Code — Tab Popout')
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(1)
      expect(main.stats.appliedCalls).toBe(1)
      expect(main.stats.unchangedCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()

      main.resetStats()
      store.setState({ activeTabId: 'tab-0-0-b' })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
      expect(main.stats.totalCalls).toBe(0)
      expect(splitSpy).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it('keyed writes match full windowViewRecordOf oracle and resend unkept facts on the next save', async () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
      const store = createTestStore()
      const main = createMainHarness({ senderWindowKey: MAIN_WINDOW_KEY })
      seedMultiPartitionFleet(store, 4)
      seedMainPartitionsFromStore(store, main.partitions, ALL_HOSTS)

      const stop = subscribeWorkspaceSessionHostWrites({
        store,
        api: main.api,
        acknowledged: new AcknowledgedWorkspaceSessionEntries(),
        debounceMs: DEBOUNCE_MS
      })
      try {
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
        main.resetStats()

        const localWt = 'repo-0::/wt-0-0'
        store.getState().updateTabTitle('tab-0-0-a', 'Claude Code — Oracle Verified')
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
        expect(main.stats.totalCalls).toBe(1)
        expect(main.stats.appliedCalls).toBe(1)
        expect(
          main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.tabsByWorktree[localWt]?.[0]?.title
        ).toBe('Claude Code — Oracle Verified')

        // Locally drawn tab main does not hold yet: main returns unkept, and next save resends its pane focus.
        const extraTabId = 'tab-0-0-drawn'
        store.setState((s) => ({
          tabsByWorktree: {
            ...s.tabsByWorktree,
            [localWt]: [
              ...s.tabsByWorktree[localWt]!,
              { ...s.tabsByWorktree[localWt]![0]!, id: extraTabId }
            ]
          },
          unifiedTabsByWorktree: {
            ...s.unifiedTabsByWorktree,
            [localWt]: [
              ...s.unifiedTabsByWorktree[localWt]!,
              { ...s.unifiedTabsByWorktree[localWt]![0]!, id: extraTabId, entityId: extraTabId }
            ]
          },
          groupsByWorktree: {
            ...s.groupsByWorktree,
            [localWt]: [
              {
                ...s.groupsByWorktree[localWt]![0]!,
                tabOrder: [...s.groupsByWorktree[localWt]![0]!.tabOrder, extraTabId]
              }
            ]
          },
          terminalLayoutsByTabId: {
            ...s.terminalLayoutsByTabId,
            [extraTabId]: {
              root: { type: 'leaf', leafId: 'leaf-drawn' },
              activeLeafId: 'leaf-drawn',
              expandedLeafId: 'leaf-drawn',
              ptyIdsByLeafId: {}
            }
          }
        }))
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
        expect(
          main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.terminalLayoutsByTabId[extraTabId]
        ).toBeUndefined()

        const currentMain = main.partitions.get(LOCAL_EXECUTION_HOST_ID)!
        const storeState = store.getState()
        main.partitions.set(LOCAL_EXECUTION_HOST_ID, {
          ...currentMain,
          tabsByWorktree: {
            ...currentMain.tabsByWorktree,
            [localWt]: structuredClone(storeState.tabsByWorktree[localWt]!)
          },
          unifiedTabs: {
            ...currentMain.unifiedTabs,
            [localWt]: structuredClone(storeState.unifiedTabsByWorktree[localWt]!)
          },
          tabGroups: {
            ...currentMain.tabGroups,
            [localWt]: structuredClone(storeState.groupsByWorktree[localWt]!)
          },
          terminalLayoutsByTabId: {
            ...currentMain.terminalLayoutsByTabId,
            [extraTabId]: {
              root: { type: 'leaf', leafId: 'leaf-drawn' },
              activeLeafId: 'leaf-drawn',
              expandedLeafId: null,
              ptyIdsByLeafId: {}
            }
          }
        })
        store.setState((s) => ({
          terminalLayoutsByTabId: {
            ...s.terminalLayoutsByTabId,
            'tab-0-1-a': {
              ...s.terminalLayoutsByTabId['tab-0-1-a']!,
              expandedLeafId: 'leaf-tab-0-1-a'
            }
          }
        }))
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
        expect(
          main.partitions.get(LOCAL_EXECUTION_HOST_ID)?.terminalLayoutsByTabId[extraTabId]
            ?.expandedLeafId
        ).toBe('leaf-drawn')
      } finally {
        stop()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })
})

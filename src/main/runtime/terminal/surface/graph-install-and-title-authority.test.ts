import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WorkspaceLayoutStream } from './workspace-layout-stream'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import {
  bindPaneFirst,
  closeTabFirst,
  registerBoundPty
} from '../layout/bind-first-pane.test-fixture'
import { StructuredConversationLabelChanges } from '../../session-tabs/chat/structured-conversation-label-changes'
import { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { markImmutableSyncedTab } from '../identity/synced-tab-equality'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { followExportedPaneKeys } from '../identity/exported-pane-key-follow'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'

const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'
const TAB_R = '55555555-5555-4555-8555-555555555555'
const LEAF_R = '66666666-6666-4666-8666-666666666666'
const RENDERER_WT = 'repo-remote::/tmp/renderer-owned'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function makeLeafRecord(tabId: string, leafId: string, ptyId: string | null): RuntimeLeafRecord {
  return {
    tabId,
    worktreeId: WORKTREE_ID,
    leafId,
    paneRuntimeId: -1,
    ptyId,
    ptyGeneration: 0,
    connected: ptyId !== null,
    writable: ptyId !== null,
    paneTitle: null,
    paneTitleUpdatedAt: null,
    title: 'Shell',
    lastOutputAt: null,
    lastExitCode: null,
    lastExitCause: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastOscTitle: null,
    lastOscTitleAt: null
  }
}

describe('switch-on graph installs and title authority', () => {
  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'scopes session title authority and status membership across steady syncs, ownership flips, and renderer-owned changes',
    async () => {
      const { runtime } = setupLayoutOwnerRuntime()
      runtime.attachWindow(1)
      bindPaneFirst(runtime, {
        worktreeId: WORKTREE_ID,
        tabId: TAB_A,
        leafId: LEAF_A,
        ptyId: 'pty-a'
      })
      runtime.registerPty('pty-a', WORKTREE_ID, null, { tabId: TAB_A, leafId: LEAF_A })

      const rendererSnapshot = (resolvesSessionTitle: boolean, version: number) => ({
        worktree: RENDERER_WT,
        publicationEpoch: 'gen-1',
        snapshotVersion: version,
        activeGroupId: 'grp-r',
        activeTabId: `${TAB_R}::${LEAF_R}`,
        activeTabType: 'terminal' as const,
        tabs: [
          {
            id: `${TAB_R}::${LEAF_R}`,
            type: 'terminal' as const,
            parentTabId: TAB_R,
            leafId: LEAF_R,
            ptyId: 'pty-r',
            title: 'Remote Shell',
            isActive: true,
            ...(resolvesSessionTitle ? { resolvesSessionTitle: true as const } : {})
          }
        ]
      })

      // First graph transitions from not-ready to ready (full capture path).
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [rendererSnapshot(true, 1)],
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects protected runtime method.
      const internal = runtime as unknown as {
        captureSessionTitleAuthority: () => ReadonlyMap<string, ReadonlySet<string>>
      }
      expect(
        internal.captureSessionTitleAuthority().get(RENDERER_WT)?.has(`${TAB_R}::${LEAF_R}`)
      ).toBe(true)

      const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
      // Without the oracle forcing a full recompute for verification, steady syncs must stay scoped.
      const captureSpy = vi.spyOn(internal, 'captureSessionTitleAuthority')

      // Steady-state unchanged sync: scoped path runs without scanning all workspaces.
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [],
        unchangedMobileSessionWorktrees: [RENDERER_WT],
        rendererGeneration: 'gen-1'
      })
      if (prevOracle !== '1') {
        expect(captureSpy).not.toHaveBeenCalled()
      }

      // Renderer-owned workspace stops resolving session title while main-owned workspace stays untouched.
      const beforeRemote = runtime.mobileSessionTabsByWorktree.get(RENDERER_WT)
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [rendererSnapshot(false, 2)],
        rendererGeneration: 'gen-1'
      })
      if (prevOracle !== '1') {
        expect(captureSpy).not.toHaveBeenCalled()
      }
      captureSpy.mockRestore()
      expect(
        internal.captureSessionTitleAuthority().get(RENDERER_WT)?.has(`${TAB_R}::${LEAF_R}`) ??
          false
      ).toBe(false)
      expect(runtime.mobileSessionTabsByWorktree.get(RENDERER_WT)?.snapshotVersion).toBeGreaterThan(
        beforeRemote!.snapshotVersion
      )

      // Ownership flip and non-main retirement under the full-recompute oracle.
      process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
      try {
        // Close the last main-owned tab so WORKTREE_ID leaves ownedWorkspaces, then add a new one.
        closeTabFirst(runtime, { worktreeId: WORKTREE_ID, tabId: TAB_A })
        await flushMicrotasks()
        await runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          mobileSessionTabs: [],
          unchangedMobileSessionWorktrees: [RENDERER_WT],
          rendererGeneration: 'gen-1'
        })

        bindPaneFirst(runtime, {
          worktreeId: WORKTREE_ID,
          tabId: TAB_B,
          leafId: LEAF_B,
          ptyId: 'pty-b'
        })
        runtime.registerPty('pty-b', WORKTREE_ID, null, { tabId: TAB_B, leafId: LEAF_B })
        await flushMicrotasks()
        await runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          mobileSessionTabs: [],
          unchangedMobileSessionWorktrees: [RENDERER_WT],
          rendererGeneration: 'gen-1'
        })
        const listed = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
        expect(listed.tabs.map((t) => t.id)).toContain(`${TAB_B}::${LEAF_B}`)

        // Omitting RENDERER_WT retires the non-main snapshot while preserving main-owned WORKTREE_ID.
        await runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          mobileSessionTabs: [],
          unchangedMobileSessionWorktrees: [],
          rendererGeneration: 'gen-1'
        })
        expect(runtime.mobileSessionTabsByWorktree.has(RENDERER_WT)).toBe(false)
        expect(runtime.mobileSessionTabsByWorktree.has(WORKTREE_ID)).toBe(true)
      } finally {
        if (prevOracle === undefined) {
          delete process.env.ORCA_LAYOUT_CACHE_ORACLE
        } else {
          process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
        }
      }
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'drains pending rows in terminalRegistered and skips redundant republish on duplicate registerPty or queued microtask',
    async () => {
      const { runtime } = setupLayoutOwnerRuntime()
      runtime.attachWindow(1)
      registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, { tabId: TAB_A, leafId: LEAF_A })
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [],
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spies on protected installWindowGraph.
      const internal = runtime as unknown as {
        installWindowGraph: (...args: unknown[]) => unknown
        leaves: ReadonlyMap<string, RuntimeLeafRecord>
      }
      const installSpy = vi.spyOn(internal, 'installWindowGraph')

      // Bind a new pane and register its PTY (like spawnInAdmittedPane + registerPersistedPtySpawn).
      bindPaneFirst(runtime, {
        worktreeId: WORKTREE_ID,
        tabId: TAB_B,
        leafId: LEAF_B,
        ptyId: 'pty-b'
      })
      runtime.registerPty('pty-b', WORKTREE_ID, null, { tabId: TAB_B, leafId: LEAF_B })
      expect(installSpy).toHaveBeenCalledTimes(1)
      expect(internal.leaves.get(`${TAB_B}::${LEAF_B}`)?.ptyId).toBe('pty-b')

      // A duplicate registerPty for the same already-bound PTY (like splitPaneInMain after spawn) must not reinstall.
      runtime.registerPty('pty-b', WORKTREE_ID, null)
      expect(installSpy).toHaveBeenCalledTimes(1)

      // The queued microtask from onChanged / terminalChanged must also not trigger a second reinstall.
      await flushMicrotasks()
      expect(installSpy).toHaveBeenCalledTimes(1)

      // Held rows are up to date with the new pane.
      const listed = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      expect(listed.tabs.map((t) => t.id)).toContain(`${TAB_B}::${LEAF_B}`)
      installSpy.mockRestore()
    }
  )

  it('keeps leaves Map identity and revision unchanged in replaceLeaves when leaves are identical, and reuses marked immutable tabs safely', () => {
    let retireCalls = 0
    const source = new TerminalIdentitySource(() => {
      retireCalls++
    })
    const leaf = makeLeafRecord(TAB_A, LEAF_A, 'pty-a')
    source.replaceLeaves(new Map([[`${TAB_A}::${LEAF_A}`, leaf]]))
    const installed = source.leaves
    const installedRecord = installed.get(`${TAB_A}::${LEAF_A}`)!
    const rev = source.revision
    const retires = retireCalls

    // Passing the exact installed leaf records back in a new Map keeps identity and revision.
    source.replaceLeaves(new Map([[`${TAB_A}::${LEAF_A}`, installedRecord]]))
    expect(source.leaves).toBe(installed)
    expect(source.revision).toBe(rev)
    expect(retireCalls).toBe(retires)

    // Marked immutable tabs reuse stored copies by identity; unmarked caller tabs still detect in-place edits.
    const immutable = markImmutableSyncedTab({
      tabId: TAB_A,
      worktreeId: WORKTREE_ID,
      title: 'Immutable',
      activeLeafId: LEAF_A,
      layout: { type: 'leaf', leafId: LEAF_A }
    })
    const mutable = {
      tabId: TAB_B,
      worktreeId: WORKTREE_ID,
      title: 'Mutable',
      activeLeafId: LEAF_B,
      layout: { type: 'leaf' as const, leafId: LEAF_B }
    }
    source.replaceTabs([immutable, mutable])
    const tabsRef = source.tabs
    source.replaceTabs([immutable, mutable])
    expect(source.tabs).toBe(tabsRef)

    mutable.title = 'Edited In Place'
    source.replaceTabs([immutable, mutable])
    expect(source.tabs).not.toBe(tabsRef)
    expect(source.tabs.get(TAB_B)?.title).toBe('Edited In Place')

    // A distinct marked immutable tab object with the same tabId must replace the previous copy (kills M14).
    const immutableUpdated = markImmutableSyncedTab({
      tabId: TAB_A,
      worktreeId: WORKTREE_ID,
      title: 'Immutable Replaced',
      activeLeafId: LEAF_A,
      layout: { type: 'leaf', leafId: LEAF_A }
    })
    source.replaceTabs([immutableUpdated, mutable])
    expect(source.tabs.get(TAB_A)?.title).toBe('Immutable Replaced')
  })

  it('scopes StructuredConversationLabelChanges.reconcile identically when writtenRefs are present', () => {
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {},
      unifiedTabs: {
        'wt-1': [
          {
            id: 'ut-1',
            entityId: 'chat-1',
            worktreeId: 'wt-1',
            contentType: 'agent-session',
            label: 'Chat 1',
            color: null,
            groupId: 'g-1',
            sortOrder: 0,
            createdAt: 1,
            customLabel: 'Initial'
          }
        ],
        'wt-2': [
          {
            id: 'ut-2',
            entityId: 'chat-2',
            worktreeId: 'wt-2',
            contentType: 'agent-session',
            label: 'Chat 2',
            color: null,
            groupId: 'g-2',
            sortOrder: 0,
            createdAt: 1,
            customLabel: 'Unchanged'
          }
        ]
      }
    }

    const makeTracker = () => {
      const store = {
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID]
      }
      const tracker = new StructuredConversationLabelChanges(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the two RuntimeStore methods StructuredConversationLabelChanges reads.
        store as never,
        () => LOCAL_EXECUTION_HOST_ID
      )
      tracker.seed('wt-1')
      tracker.seed('wt-2')
      return tracker
    }

    const scoped = makeTracker()
    const unscoped = makeTracker()

    // Update wt-1 customLabel alongside a tab share ref (e.g. terminal retirement / patchWindowSession).
    session = {
      ...session,
      unifiedTabs: {
        ...session.unifiedTabs,
        'wt-1': [{ ...session.unifiedTabs!['wt-1']![0]!, customLabel: 'Renamed' }]
      }
    }

    const scopedChanges = scoped.reconcile(
      LOCAL_EXECUTION_HOST_ID,
      false,
      new Set(['wt-1']),
      new Set([rowShareRef(TAB_A)])
    )
    const unscopedChanges = unscoped.reconcile(LOCAL_EXECUTION_HOST_ID, false)

    expect(scopedChanges).toEqual(unscopedChanges)
    expect(scopedChanges.get('wt-1')?.get('chat-1')).toBe('Renamed')
  })

  it('scopes StructuredConversationLabelChanges.reconcile across multi-partition stores without scanning untouched workspaces', () => {
    const REMOTE_1 = 'ssh:remote-1' as const
    const REMOTE_2 = 'ssh:remote-2' as const
    const makeChatTab = (worktreeId: string, entityId: string, customLabel: string) => ({
      id: `ut-${entityId}`,
      entityId,
      worktreeId,
      contentType: 'agent-session' as const,
      label: entityId,
      color: null,
      groupId: `g-${entityId}`,
      sortOrder: 0,
      createdAt: 1,
      customLabel
    })
    const sessions = new Map<string, WorkspaceSessionState>([
      [
        LOCAL_EXECUTION_HOST_ID,
        {
          ...getDefaultWorkspaceSession(),
          tabsByWorktree: {},
          unifiedTabs: {
            'wt-local': [makeChatTab('wt-local', 'chat-local', 'Local Initial')],
            'wt-twin': [makeChatTab('wt-twin', 'chat-twin', 'Local Twin')]
          }
        }
      ],
      [
        REMOTE_1,
        {
          ...getDefaultWorkspaceSession(),
          tabsByWorktree: {},
          unifiedTabs: {
            'wt-r1': [makeChatTab('wt-r1', 'chat-r1', 'Remote1 Initial')]
          }
        }
      ],
      [
        REMOTE_2,
        {
          ...getDefaultWorkspaceSession(),
          tabsByWorktree: {},
          unifiedTabs: {
            'wt-r2': [makeChatTab('wt-r2', 'chat-r2', 'Remote2 Initial')]
          }
        }
      ]
    ])
    let twinHost: 'local' | typeof REMOTE_1 = LOCAL_EXECUTION_HOST_ID
    const resolveHost = (workspaceId: string) => {
      if (workspaceId === 'wt-r1') {
        return REMOTE_1
      }
      if (workspaceId === 'wt-r2') {
        return REMOTE_2
      }
      if (workspaceId === 'wt-twin') {
        return twinHost
      }
      return LOCAL_EXECUTION_HOST_ID
    }
    const makeTracker = (onSessionRead?: () => void) => {
      const store = {
        getWorkspaceSession: (hostId: string) => {
          onSessionRead?.()
          return sessions.get(hostId)
        },
        getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID, REMOTE_1, REMOTE_2]
      }
      const tracker = new StructuredConversationLabelChanges(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only the RuntimeStore methods read by StructuredConversationLabelChanges.
        store as never,
        resolveHost
      )
      for (const id of ['wt-local', 'wt-twin', 'wt-r1', 'wt-r2']) {
        tracker.seed(id)
      }
      return tracker
    }

    const scoped = makeTracker()
    const unscoped = makeTracker()

    // Track property reads on REMOTE_1's tabsByWorktree to ensure untouched workspaces are not scanned.
    const checkedKeys = new Set<string>()
    const rawR1 = sessions.get(REMOTE_1)!
    const trackedTabsByWorktree = new Proxy(rawR1.tabsByWorktree, {
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string') {
          checkedKeys.add(prop)
        }
        return Object.getOwnPropertyDescriptor(target, prop)
      },
      get(target, prop) {
        if (typeof prop === 'string') {
          checkedKeys.add(prop)
          return target[prop]
        }
        return undefined
      }
    })
    sessions.set(REMOTE_1, {
      ...rawR1,
      tabsByWorktree: trackedTabsByWorktree,
      unifiedTabs: {
        ...rawR1.unifiedTabs,
        'wt-r1': [makeChatTab('wt-r1', 'chat-r1', 'Remote1 Renamed')]
      }
    })

    // Canonical `worktree:<id>` key in writtenWorkspaces still reconciles the raw-keyed baseline.
    const scopedRename = scoped.reconcile(REMOTE_1, false, new Set(['worktree:wt-r1']))
    expect(checkedKeys.has('wt-r1')).toBe(true)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      expect(checkedKeys.has('wt-local')).toBe(false)
      expect(checkedKeys.has('wt-r2')).toBe(false)
      expect(checkedKeys.has('wt-twin')).toBe(false)
    }
    const unscopedRename = unscoped.reconcile(REMOTE_1, false)
    expect(scopedRename).toEqual(unscopedRename)
    expect(scopedRename.get('wt-r1')?.get('chat-r1')).toBe('Remote1 Renamed')

    // Cross-partition reroute: REMOTE_1 claims wt-twin and becomes its resolved host.
    twinHost = REMOTE_1
    const afterRenameR1 = sessions.get(REMOTE_1)!
    sessions.set(REMOTE_1, {
      ...afterRenameR1,
      unifiedTabs: {
        ...afterRenameR1.unifiedTabs,
        'wt-twin': [makeChatTab('wt-twin', 'chat-twin', 'Remote1 Twin')]
      }
    })
    const scopedReroute = scoped.reconcile(REMOTE_1, false, new Set(['wt-twin']))
    const unscopedReroute = unscoped.reconcile(REMOTE_1, false)
    expect(scopedReroute).toEqual(unscopedReroute)
    expect(scopedReroute.get('wt-twin')?.get('chat-twin')).toBe('Remote1 Twin')
  })

  it('followExportedPaneKeys handles single-pass Map.values() iterators with and without spawnPaneKey', () => {
    const transferSpy = vi.spyOn(agentHookServer, 'transferPaneAuthority')
    const returnSpy = vi.spyOn(agentHookServer, 'returnPaneAuthority')
    const resolveSpy = vi
      .spyOn(agentHookServer, 'resolvePaneAuthorityOwner')
      .mockReturnValue(`${TAB_A}:${LEAF_A}`)

    try {
      // No spawnPaneKey: paneKeyOf is never invoked.
      const noSpawn = new Map<
        string,
        { ptyId: string; connected: boolean; spawnPaneKey: string | null }
      >([['pty-1', { ptyId: 'pty-1', connected: true, spawnPaneKey: null }]])
      const paneKeyOf = vi.fn(() => `${TAB_A}:${LEAF_A}`)
      followExportedPaneKeys(noSpawn.values(), paneKeyOf)
      expect(paneKeyOf).not.toHaveBeenCalled()

      // Single-pass Map.values() with a re-homed PTY transfers authority to the new pane.
      const rehomed = new Map([
        ['pty-2', { ptyId: 'pty-2', connected: true, spawnPaneKey: `${TAB_A}:${LEAF_A}` }]
      ])
      followExportedPaneKeys(rehomed.values(), () => `${TAB_B}:${LEAF_B}`)
      expect(transferSpy).toHaveBeenCalledWith(
        `${TAB_A}:${LEAF_A}`,
        `${TAB_B}:${LEAF_B}`,
        'pty-2',
        expect.any(Number),
        { authorityVerified: true }
      )
    } finally {
      transferSpy.mockRestore()
      returnSpy.mockRestore()
      resolveSpy.mockRestore()
    }
  })

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'TerminalSurfaceIndex.invalidateRouting preserves cached surfaces when routes are unchanged and invalidates when a workspace route, host list, catalog, or listing token changes',
    () => {
      const stateListeners = new Set<(domains?: readonly string[]) => void>()
      const session: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [WORKTREE_ID]: [
            {
              id: TAB_A,
              worktreeId: WORKTREE_ID,
              title: 'Shell',
              customTitle: null,
              color: null,
              ptyId: 'pty-a',
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        terminalLayoutsByTabId: {
          [TAB_A]: {
            root: { type: 'leaf', leafId: LEAF_A },
            activeLeafId: LEAF_A,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
          }
        }
      }

      let home: ExecutionHostId | null = LOCAL_EXECUTION_HOST_ID
      let listingToken: object = {}
      let hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID]
      const store = {
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds,
        onStateWritten: (listener: (domains?: readonly string[]) => void) => {
          stateListeners.add(listener)
          return () => {
            stateListeners.delete(listener)
          }
        }
      }
      const stream = new WorkspaceLayoutStream({
        store: () => store,
        homeHostId: () => home,
        liveTitle: () => null,
        paneStartFact: () => null,
        routeListingToken: () => listingToken
      })
      const index = new TerminalSurfaceIndex({
        reads: () => stream,
        hostIds: () => hostIds,
        homeHostId: () => home,
        onStateWritten: (listener) => store.onStateWritten(listener),
        routeListingToken: () => listingToken,
        generatedTitlesEnabled: () => false,
        onChanged: () => {}
      })
      index.start()
      const first = index.surfaces()
      expect(first.worktreeIds.has(WORKTREE_ID)).toBe(true)

      // Unchanged route for affected worktree keeps routes clean and reuses the exact surfaces object.
      expect(index.invalidateRouting([WORKTREE_ID])).toBe(false)
      expect(index.surfaces()).toBe(first)

      // Route change for affected worktree invalidates routing immediately.
      home = null
      expect(index.invalidateRouting([WORKTREE_ID])).toBe(true)
      const movedOff = index.surfaces()
      expect(movedOff.worktreeIds.has(WORKTREE_ID)).toBe(false)

      // Catalog write via onStateWritten invalidates routing even without invalidateRouting.
      home = LOCAL_EXECUTION_HOST_ID
      for (const listener of stateListeners) {
        listener(['repos'])
      }
      const movedBack = index.surfaces()
      expect(movedBack.worktreeIds.has(WORKTREE_ID)).toBe(true)

      // Host list change invalidates routing on scoped check.
      hostIds = [LOCAL_EXECUTION_HOST_ID, toSshExecutionHostId('target-1')]
      expect(index.invalidateRouting([WORKTREE_ID])).toBe(true)
      hostIds = [LOCAL_EXECUTION_HOST_ID]
      expect(index.surfaces().worktreeIds.has(WORKTREE_ID)).toBe(true)

      // Listing token change invalidates routing on next surfaces() read.
      home = null
      listingToken = {}
      expect(index.surfaces().worktreeIds.has(WORKTREE_ID)).toBe(false)
      index.stop()
    }
  )

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'scoped session title authority touches worktrees whose main ownership flips without a snapshot write',
    async () => {
      const { runtime } = setupLayoutOwnerRuntime()
      runtime.attachWindow(1)
      bindPaneFirst(runtime, {
        worktreeId: WORKTREE_ID,
        tabId: TAB_A,
        leafId: LEAF_A,
        ptyId: 'pty-a'
      })
      runtime.registerPty('pty-a', WORKTREE_ID, null, { tabId: TAB_A, leafId: LEAF_A })
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [],
        rendererGeneration: 'gen-1'
      })
      await flushMicrotasks()

      // Ensure held main row resolves session titles (simulating an active session title surface).
      const stored = runtime.mobileSessionTabsByWorktree.get(WORKTREE_ID)!
      runtime.mobileSessionTabsByWorktree.set(WORKTREE_ID, {
        ...stored,
        tabs: stored.tabs.map((tab) =>
          tab.type === 'terminal' ? { ...tab, resolvesSessionTitle: true } : tab
        )
      })

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test exercises protected title authority helper directly.
      const internal = runtime as unknown as {
        beginScopedSessionTitleAuthority: (
          windowId: number,
          rendererGeneration: string
        ) => {
          recordOwnershipChange: (prev: ReadonlySet<string>, next: ReadonlySet<string>) => void
          republish: (alreadyChanged?: ReadonlySet<string>) => void
        } | null
        mainSurfaces: () => {
          ownedWorkspaces: () => ReadonlySet<string>
          terminalChanged: (worktreeIds?: Iterable<string>) => void
        }
        tryGetWorkspaceSessionHostIdForWorktree: (worktreeId: string) => ExecutionHostId | null
      }
      const touchSpy = vi.spyOn(runtime, 'touchSessionTabList')
      const routeSpy = vi.spyOn(internal, 'tryGetWorkspaceSessionHostIdForWorktree')

      // Flip ownership off main without calling storeMobileSessionSnapshot (kills M2).
      const ownedBefore = internal.mainSurfaces().ownedWorkspaces()
      expect(ownedBefore.has(WORKTREE_ID)).toBe(true)
      const scopedLeave = internal.beginScopedSessionTitleAuthority(1, 'gen-1')!
      expect(scopedLeave).not.toBeNull()
      routeSpy.mockReturnValue(null)
      internal.mainSurfaces().terminalChanged([WORKTREE_ID])
      const ownedAfterLeave = internal.mainSurfaces().ownedWorkspaces()
      expect(ownedAfterLeave.has(WORKTREE_ID)).toBe(false)
      scopedLeave.recordOwnershipChange(ownedBefore, ownedAfterLeave)
      scopedLeave.republish()
      expect(touchSpy).toHaveBeenCalledWith({ workspaceId: WORKTREE_ID, holder: undefined })

      // Flip ownership back onto main without calling storeMobileSessionSnapshot.
      touchSpy.mockClear()
      const scopedEnter = internal.beginScopedSessionTitleAuthority(1, 'gen-1')!
      routeSpy.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
      internal.mainSurfaces().terminalChanged([WORKTREE_ID])
      const ownedAfterEnter = internal.mainSurfaces().ownedWorkspaces()
      expect(ownedAfterEnter.has(WORKTREE_ID)).toBe(true)
      scopedEnter.recordOwnershipChange(ownedAfterLeave, ownedAfterEnter)
      scopedEnter.republish()
      expect(touchSpy).toHaveBeenCalledWith({ workspaceId: WORKTREE_ID, holder: undefined })
      routeSpy.mockRestore()
      touchSpy.mockRestore()
    }
  )

  it('bumps stored snapshot version on graph-only visible changes without an incoming mobile frame', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.attachWindow(1)
    const leaf = {
      tabId: TAB_R,
      worktreeId: RENDERER_WT,
      leafId: LEAF_R,
      paneRuntimeId: 10,
      ptyId: 'pty-r',
      paneTitle: 'Initial Pane',
      title: 'Remote Shell'
    }
    const tab = {
      tabId: TAB_R,
      worktreeId: RENDERER_WT,
      title: 'Remote Shell',
      activeLeafId: LEAF_R,
      layout: { type: 'leaf' as const, leafId: LEAF_R }
    }
    await runtime.syncWindowGraph(1, {
      tabs: [tab],
      leaves: [leaf],
      mobileSessionTabs: [
        {
          worktree: RENDERER_WT,
          publicationEpoch: 'gen-1',
          snapshotVersion: 1,
          activeGroupId: 'grp-r',
          activeTabId: `${TAB_R}::${LEAF_R}`,
          activeTabType: 'terminal',
          tabs: [
            {
              id: `${TAB_R}::${LEAF_R}`,
              type: 'terminal',
              parentTabId: TAB_R,
              leafId: LEAF_R,
              ptyId: 'pty-r',
              title: 'Remote Shell',
              isActive: true
            }
          ]
        }
      ],
      rendererGeneration: 'gen-1'
    })
    const versionBefore = runtime.mobileSessionTabsByWorktree.get(RENDERER_WT)!.snapshotVersion

    // Graph-only pane title change with no mobileSessionTabs frame must bump snapshotVersion (kills M12).
    await runtime.syncWindowGraph(1, {
      tabs: [tab],
      leaves: [{ ...leaf, paneTitle: 'Updated Pane' }],
      mobileSessionTabs: [],
      unchangedMobileSessionWorktrees: [RENDERER_WT],
      rendererGeneration: 'gen-1'
    })
    expect(runtime.mobileSessionTabsByWorktree.get(RENDERER_WT)!.snapshotVersion).toBeGreaterThan(
      versionBefore
    )
  })
})

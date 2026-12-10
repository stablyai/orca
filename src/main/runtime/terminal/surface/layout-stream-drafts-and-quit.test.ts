import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { windowViewRecordOf } from '../../../../shared/workspace-layout/persistence/window-view-record'
import {
  buildFreshSessionRefs,
  cachedSessionRefs,
  invalidateCachedSessionRefs,
  MAX_CACHED_SESSION_SLOTS
} from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  createRendererShutdownCheckpointService,
  type RendererShutdownCapture
} from '../../../core-desktop/renderer-shutdown-checkpoint-service'
import { buildProfileStateCutoverFixture } from '../../../persistence/profile-state-cutover-fixture'
import { ProfileStateSqliteAuthority } from '../../../persistence/profile-state/profile-state-sqlite-authority'
import { Store } from '../../../persistence/loading-store/store'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  invalidateCachedSessionRefs()
  resetLayoutFallbackCounters()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function replayWindowLayouts(
  snapshot: readonly { key: string; layout: PublishedWorkspaceLayout }[],
  events: readonly WorkspaceLayoutStreamEvent[]
): Map<string, PublishedWorkspaceLayout> {
  const drawn = new Map(snapshot.map((entry) => [entry.key, entry.layout]))
  for (const event of events) {
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(drawn.get(change.key), change)
        if (next) {
          drawn.set(change.key, next)
        } else {
          drawn.delete(change.key)
        }
      }
    } else if (event.type === 'workspace') {
      drawn.set(event.key, event.layout)
    } else {
      drawn.delete(event.key)
    }
  }
  return drawn
}

function makeTerminalSession(wsPrefix: number, count: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    openFilesByWorktree: {}
  }
  for (let i = 0; i < count; i += 1) {
    const ws = key(wsPrefix + i)
    addTerminal(session, ws, `tab-${wsPrefix + i}`, [leaf(wsPrefix + i)])
  }
  return session
}

async function createRealQuitHarness() {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-quit-suppress-app-'))
  const dir = mkdtempSync(join(tmpdir(), 'orca-quit-suppress-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  const dbPath = join(dir, 'profile-state.db')
  const authority = new ProfileStateSqliteAuthority(dbPath, 'quit-suppress-test')

  const localWs = key(1)
  const sshHost: ExecutionHostId = 'ssh:remote-1'
  const sshWs = key(2)
  const runtimeHost: ExecutionHostId = 'runtime:env-1'
  const runtimeWs = key(3)

  const initial = buildProfileStateCutoverFixture(dir)
  const localSession = makeTerminalSession(1, 1)
  const filePath = '/work/wt-1/notes.ts'
  localSession.openFilesByWorktree![localWs] = [
    {
      filePath,
      relativePath: 'notes.ts',
      worktreeId: localWs,
      language: 'typescript',
      dirtyDraftContent: 'draft v1',
      lastKnownDiskSignature: 'sig-1'
    }
  ]
  localSession.unifiedTabs![localWs]!.push({
    id: 'ed-1',
    entityId: filePath,
    worktreeId: localWs,
    contentType: 'editor',
    label: 'notes.ts',
    customLabel: null,
    color: null,
    groupId: localSession.tabGroups![localWs]![0]!.id,
    sortOrder: 1,
    createdAt: 2
  })
  localSession.tabGroups![localWs]![0]!.tabOrder.push('ed-1')

  const sshSession = makeTerminalSession(2, 1)
  const runtimeSession = makeTerminalSession(3, 1)

  initial.repos = [
    ...initial.repos,
    {
      id: 'repo-1',
      path: '/work/wt-1',
      displayName: 'Repo 1',
      badgeColor: '#737373',
      addedAt: 1
    }
  ]
  initial.workspaceSession = localSession
  initial.workspaceSessionsByHostId = {
    [sshHost]: sshSession,
    [runtimeHost]: runtimeSession
  }
  authority.writeSerializedState(Buffer.from(JSON.stringify(initial)))

  const store = new Store({
    dataFile: join(dir, 'orca-data.json'),
    profileStateAuthority: authority
  })
  cleanups.push(async () => {
    await store.freezeWritesAsync()
    rmSync(dir, { recursive: true, force: true })
    rmSync(appDir, { recursive: true, force: true })
  })
  await store.flushPendingOrThrowAsync()

  const hostByWs = new Map<string, ExecutionHostId>([
    [localWs, LOCAL_EXECUTION_HOST_ID],
    [sshWs, sshHost],
    [runtimeWs, runtimeHost]
  ])
  const homeHostId = (ws: string): ExecutionHostId | null => hostByWs.get(ws) ?? null

  let quitting = false
  const stream = new WorkspaceLayoutStream({
    store: () => store,
    homeHostId,
    liveTitle: () => null,
    isQuitting: () => quitting
  })

  const windowEvents: WorkspaceLayoutStreamEvent[] = []
  const windowSub = stream.subscribeForWindow({
    windowKey: MAIN_WINDOW_KEY,
    shareOf: () => ({ kind: 'all' }),
    onEvent: (event) => windowEvents.push(event)
  })

  const heldRows = new MobileSessionSnapshotsByWorktree()
  let replaceHeldRowsCalls = 0
  const publisher = new MainSurfacePublisher({
    store: () => store,
    reads: () => stream,
    homeHostId,
    registered: () => null,
    exited: () => false,
    paneStartFact: () => null,
    readyGraphPublisher: () => 1,
    publish: () => {},
    heldRows: () => heldRows,
    replaceHeldRows: (worktreeId, next) => {
      replaceHeldRowsCalls += 1
      const before = heldRows.get(worktreeId)
      heldRows.set(worktreeId, next)
      return before !== next
    },
    fenceRows: (rows) => rows,
    viewOf: () => null,
    publicationEpoch: () => 'gen-1',
    worktreeInstanceId: () => undefined,
    runtimePageIds: () => new Set(),
    livePage: () => ({ certificateFailure: null }),
    keepsRuntimePage: () => false,
    isQuitting: () => quitting
  })

  publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
  publisher.refreshOwnedRows()
  await flushMicrotasks()

  const readDiskState = (): PersistedState => {
    const reader = new ProfileStateSqliteAuthority(dbPath, 'quit-suppress-test')
    try {
      const state: PersistedState = JSON.parse(reader.readSerializedState() ?? '{}')
      return state
    } finally {
      reader.close()
    }
  }

  return {
    store,
    stream,
    publisher,
    windowSub,
    windowEvents,
    heldRows,
    localWs,
    sshHost,
    sshWs,
    runtimeHost,
    runtimeWs,
    filePath,
    homeHostId,
    readDiskState,
    setQuitting: (value: boolean) => {
      quitting = value
    },
    getReplaceHeldRowsCalls: () => replaceHeldRowsCalls,
    resetReplaceHeldRowsCalls: () => {
      replaceHeldRowsCalls = 0
    }
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('Fix 3B & 3C: main fallback reductions', () => {
  it('3B: does not count cold first-time session_refs_cache slot init as a fallback, while still counting existing rescan and LRU eviction', () => {
    invalidateCachedSessionRefs()
    const refsOf = (session: WorkspaceSessionState, wsKey: string): Set<string> => {
      const refs = new Set<string>()
      for (const tab of session.tabsByWorktree[wsKey] ?? []) {
        refs.add(`tab:${tab.id}`)
      }
      return refs
    }

    const coldSession = makeTerminalSession(10, 4)
    const coldHost: ExecutionHostId = 'ssh:cold-host-1'

    resetLayoutFallbackCounters()
    const coldCached = cachedSessionRefs(coldSession, refsOf, coldHost)
    expect(coldCached).not.toBeNull()
    expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
    const freshOracle = buildFreshSessionRefs(coldSession, coldCached!.keys(), refsOf)
    expect(coldCached!.refs.size).toBe(freshOracle!.size)
    for (const wsKey of coldCached!.keys()) {
      expect(coldCached!.refs.get(wsKey)).toEqual(freshOracle!.get(wsKey))
    }

    // Untracked mutation on an already-warm slot must still count as a fallback full scan.
    const mutated: WorkspaceSessionState = {
      ...coldSession,
      tabsByWorktree: {
        ...coldSession.tabsByWorktree,
        [key(10)]: coldSession.tabsByWorktree[key(10)]!.map((tab) => ({
          ...tab,
          title: 'Untracked rename'
        }))
      }
    }
    resetLayoutFallbackCounters()
    cachedSessionRefs(mutated, refsOf, coldHost)
    expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(1)

    // Filling > MAX_CACHED_SESSION_SLOTS evicts coldHost; re-reading the evicted partition must count as a fallback.
    for (let i = 0; i < MAX_CACHED_SESSION_SLOTS; i += 1) {
      cachedSessionRefs(coldSession, refsOf, `ssh:fill-host-${i}`)
    }
    resetLayoutFallbackCounters()
    cachedSessionRefs(mutated, refsOf, coldHost)
    expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(1)
  })

  it('3B: skips noteDraftWrite on non-editor writes (0 window_drafts.full_drawn_scan) and still syncs real editor draft writes', async () => {
    const ws1 = key(100)
    const ws2 = key(101)
    const filePath = '/work/wt-100/app.ts'
    const fileKey = editorFileKey({ filePath })

    let session = makeTerminalSession(100, 2)
    session.openFilesByWorktree![ws1] = [
      {
        filePath,
        relativePath: 'app.ts',
        worktreeId: ws1,
        language: 'typescript',
        dirtyDraftContent: 'initial draft',
        lastKnownDiskSignature: 'sig-1'
      }
    ]
    session.unifiedTabs![ws1]!.push({
      id: 'ed-100',
      entityId: filePath,
      worktreeId: ws1,
      contentType: 'editor',
      label: 'app.ts',
      customLabel: null,
      color: null,
      groupId: session.tabGroups![ws1]![0]!.id,
      sortOrder: 1,
      createdAt: 2
    })
    session.tabGroups![ws1]![0]!.tabOrder.push('ed-100')

    let notifyWritten:
      | ((hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void)
      | null = null
    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: (listener) => {
          notifyWritten = listener
          return () => {}
        },
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null
    })

    const mainEvents: WorkspaceLayoutStreamEvent[] = []
    const popoutEvents: WorkspaceLayoutStreamEvent[] = []
    const mainSub = stream.subscribeForWindow({
      windowKey: MAIN_WINDOW_KEY,
      shareOf: () => ({ kind: 'all' }),
      onEvent: (event) => mainEvents.push(event)
    })
    const popoutSub = stream.subscribeForWindow({
      windowKey: 'popout-1',
      shareOf: (k) => (k === ws2 ? { kind: 'all' } : { kind: 'none' }),
      onEvent: (event) => popoutEvents.push(event)
    })

    // Unscoped non-editor write (same openFilesByWorktree reference) must skip noteDraftWrite -> 0 full_drawn_scan.
    resetLayoutFallbackCounters()
    session = {
      ...session,
      activeWorktreeId: ws2,
      tabsByWorktree: {
        ...session.tabsByWorktree,
        [ws2]: session.tabsByWorktree[ws2]!.map((tab) => ({ ...tab, title: 'Renamed terminal' }))
      }
    }
    notifyWritten!(LOCAL_EXECUTION_HOST_ID, undefined)
    await stream.replyAfterCommit(async () => ({}))
    expect(readLayoutFallbackCounter('window_drafts.full_drawn_scan')).toBe(0)

    // Unscoped all-partition (hostId === null) non-editor write must also skip noteDraftWrite.
    session = { ...session, activeWorktreeId: ws1 }
    notifyWritten!(null, undefined)
    await stream.replyAfterCommit(async () => ({}))
    expect(readLayoutFallbackCounter('window_drafts.full_drawn_scan')).toBe(0)

    // Real editor draft write must still deliver the exact per-file draft record, matching a fresh full recompute.
    session = {
      ...session,
      openFilesByWorktree: {
        ...session.openFilesByWorktree,
        [ws1]: [
          {
            ...session.openFilesByWorktree![ws1]![0]!,
            dirtyDraftContent: 'edited draft v2',
            lastKnownDiskSignature: 'sig-2'
          }
        ]
      }
    }
    notifyWritten!(LOCAL_EXECUTION_HOST_ID, new Set([ws1]))
    await stream.replyAfterCommit(async () => ({}))
    expect(readLayoutFallbackCounter('window_drafts.full_drawn_scan')).toBe(0)

    const replayed = replayWindowLayouts(mainSub.snapshot, mainEvents)
    expect(replayed.get(ws1)?.editorDrafts?.[fileKey]).toEqual({
      dirtyDraftContent: 'edited draft v2',
      lastKnownDiskSignature: 'sig-2'
    })

    // Full-recompute parity against a fresh stream subscribed to the final store state.
    const oracleStream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: () => () => {},
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null
    })
    const oracleSub = oracleStream.subscribeForWindow({
      windowKey: 'oracle',
      shareOf: () => ({ kind: 'all' }),
      onEvent: () => {}
    })
    const oracleMap = new Map(oracleSub.snapshot.map((entry) => [entry.key, entry.layout]))
    expect(replayed.get(ws1)).toEqual(oracleMap.get(ws1))
    expect(replayed.get(ws2)).toEqual(oracleMap.get(ws2))

    mainSub.unsubscribe()
    popoutSub.unsubscribe()
    oracleSub.unsubscribe()
  })

  it('3C: suppresses layout-stream flushes and refreshOwnedRows during quit checkpoint while saving all partitions and UI state to disk', async () => {
    const h = await createRealQuitHarness()
    const checkpoints = createRendererShutdownCheckpointService(h.store)

    h.setQuitting(true)
    const eventsBeforeQuit = h.windowEvents.length
    h.resetReplaceHeldRowsCalls()
    resetLayoutFallbackCounters()

    // Stage local view + draft + scrollback, ssh partition, and pass-through runtime:* partition + UI state.
    const buildQuitCapture = (store: Store): RendererShutdownCapture => {
      const localCapture = structuredClone(store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID))
      localCapture.activeWorktreeId = h.localWs
      localCapture.terminalLayoutsByTabId['tab-1']!.expandedLeafId = leaf(1)
      localCapture.terminalLayoutsByTabId['tab-1']!.buffersByLeafId = {
        [leaf(1)]: 'saved quit scrollback'
      }
      localCapture.openFilesByWorktree![h.localWs]![0]!.dirtyDraftContent = 'quit draft saved'
      localCapture.openFilesByWorktree![h.localWs]![0]!.lastKnownDiskSignature = 'sig-quit'
      const localView = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, localCapture, null)

      const sshCapture = structuredClone(store.getWorkspaceSession(h.sshHost))
      sshCapture.activeWorktreeId = h.sshWs
      const sshView = windowViewRecordOf(h.sshHost, sshCapture, null)

      const runtimeCapture = structuredClone(store.getWorkspaceSession(h.runtimeHost))
      runtimeCapture.tabsByWorktree[h.runtimeWs]![0]!.title = 'Runtime Quit Title'

      return {
        sessions: [
          { state: localCapture, hostId: LOCAL_EXECUTION_HOST_ID, view: localView },
          { state: sshCapture, hostId: h.sshHost, view: sshView },
          { state: runtimeCapture, hostId: h.runtimeHost }
        ],
        ui: { sidebarWidth: 320 }
      }
    }

    const stage = checkpoints.stage(buildQuitCapture(h.store))
    expect(stage.staged).toEqual({ ok: true })
    expect(await stage.durable).toEqual({ ok: true })

    // Direct refreshOwnedRows, republish, and ownedWorkspaces (as markGraphUnavailable calls on window close) must stay suppressed during quit.
    expect(h.publisher.refreshOwnedRows()).toBe(false)
    h.publisher.republish({ force: true })
    expect(h.publisher.ownedWorkspaces().has(h.localWs)).toBe(true)
    await flushMicrotasks()

    expect(h.windowEvents.length).toBe(eventsBeforeQuit)
    expect(h.getReplaceHeldRowsCalls()).toBe(0)
    expect(readLayoutFallbackCounter('saved_partition.whole_load')).toBe(0)
    expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
    expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)
    expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
    expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(0)

    // Final quit flush must persist everything identically to an unsuppressed checkpoint.
    await h.store.flushFinalOrThrowAsync()
    const onDisk = h.readDiskState()
    expect(onDisk.workspaceSession.activeWorktreeId).toBe(h.localWs)
    expect(onDisk.workspaceSession.terminalLayoutsByTabId['tab-1']?.expandedLeafId).toBe(leaf(1))
    expect(onDisk.workspaceSession.openFilesByWorktree?.[h.localWs]?.[0]?.dirtyDraftContent).toBe(
      'quit draft saved'
    )
    expect(onDisk.workspaceSessionsByHostId?.[h.sshHost]?.activeWorktreeId).toBe(h.sshWs)
    expect(
      onDisk.workspaceSessionsByHostId?.[h.runtimeHost]?.tabsByWorktree[h.runtimeWs]?.[0]?.title
    ).toBe('Runtime Quit Title')
    expect(onDisk.ui.sidebarWidth).toBe(320)

    // Compare full persisted workspaceSession + workspaceSessionsByHostId + ui against unsuppressed quit.
    const baseline = await createRealQuitHarness()
    const baselineCheckpoints = createRendererShutdownCheckpointService(baseline.store)
    const baselineStage = baselineCheckpoints.stage(buildQuitCapture(baseline.store))
    expect(baselineStage.staged).toEqual({ ok: true })
    expect(await baselineStage.durable).toEqual({ ok: true })
    await baseline.store.flushFinalOrThrowAsync()
    const baselineDisk = baseline.readDiskState()
    expect(onDisk.workspaceSession).toEqual(baselineDisk.workspaceSession)
    expect(onDisk.workspaceSessionsByHostId).toEqual(baselineDisk.workspaceSessionsByHostId)
    expect(onDisk.ui).toEqual(baselineDisk.ui)

    baseline.windowSub.unsubscribe()
    h.windowSub.unsubscribe()
  })

  it('3C: aborting quit re-arms one reconcile that brings layouts, drafts, and owned rows to exact full-recompute parity', async () => {
    const h = await createRealQuitHarness()
    const checkpoints = createRendererShutdownCheckpointService(h.store)

    h.setQuitting(true)
    const eventsBeforeQuit = h.windowEvents.length
    h.resetReplaceHeldRowsCalls()

    // Stage an editor draft change on local and a tab title change on pass-through runtime:* during quit.
    const localCapture = structuredClone(h.store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID))
    localCapture.openFilesByWorktree![h.localWs]![0]!.dirtyDraftContent = 'draft staged before veto'
    localCapture.openFilesByWorktree![h.localWs]![0]!.lastKnownDiskSignature = 'sig-veto'
    const localView = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, localCapture, null)

    const runtimeCapture = structuredClone(h.store.getWorkspaceSession(h.runtimeHost))
    runtimeCapture.tabsByWorktree[h.runtimeWs]![0]!.title = 'Runtime Staged Before Veto'

    const stage = checkpoints.stage({
      sessions: [
        { state: localCapture, hostId: LOCAL_EXECUTION_HOST_ID, view: localView },
        { state: runtimeCapture, hostId: h.runtimeHost }
      ],
      ui: {}
    })
    expect(stage.staged).toEqual({ ok: true })
    expect(await stage.durable).toEqual({ ok: true })
    await flushMicrotasks()

    // Suppressed while quit is still active.
    expect(h.windowEvents.length).toBe(eventsBeforeQuit)
    expect(h.getReplaceHeldRowsCalls()).toBe(0)

    // Quit is vetoed / cancelled: re-arm one reconcile on both layout stream and surface publisher.
    h.setQuitting(false)
    h.stream.resumeAfterQuitAborted()
    h.publisher.resumeAfterQuitAborted()
    await flushMicrotasks()

    // Window layouts + drafts match a fresh full-recompute stream.
    const replayed = replayWindowLayouts(h.windowSub.snapshot, h.windowEvents)
    const fileKey = editorFileKey({ filePath: h.filePath })
    expect(replayed.get(h.localWs)?.editorDrafts?.[fileKey]).toEqual({
      dirtyDraftContent: 'draft staged before veto',
      lastKnownDiskSignature: 'sig-veto'
    })

    const oracleStream = new WorkspaceLayoutStream({
      store: () => h.store,
      homeHostId: h.homeHostId,
      liveTitle: () => null
    })
    const oracleSub = oracleStream.subscribeForWindow({
      windowKey: 'oracle',
      shareOf: () => ({ kind: 'all' }),
      onEvent: () => {}
    })
    const oracleLayouts = new Map(oracleSub.snapshot.map((entry) => [entry.key, entry.layout]))
    expect(replayed.get(h.localWs)).toEqual(oracleLayouts.get(h.localWs))
    expect(replayed.get(h.sshWs)).toEqual(oracleLayouts.get(h.sshWs))
    expect(replayed.get(h.runtimeWs)).toEqual(oracleLayouts.get(h.runtimeWs))

    // Held session rows match a fresh full-recompute MainSurfacePublisher.
    const oracleRows = new Map<string, RuntimeMobileSessionTabsSnapshot>()
    const oraclePublisher = new MainSurfacePublisher({
      store: () => ({
        getWorkspaceSession: (id) => h.store.getWorkspaceSession(id),
        getWorkspaceSessionHostIds: () => h.store.getWorkspaceSessionHostIds(),
        getAllWorkspaceSessionPartitionIds: () => h.store.getAllWorkspaceSessionPartitionIds(),
        getSettings: () => getDefaultSettings('/tmp')
      }),
      reads: () => oracleStream,
      homeHostId: h.homeHostId,
      registered: () => null,
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => 1,
      publish: () => {},
      heldRows: () => oracleRows,
      replaceHeldRows: (worktreeId, next) => {
        oracleRows.set(worktreeId, next)
        return true
      },
      fenceRows: (rows) => rows,
      viewOf: () => null,
      publicationEpoch: () => 'gen-1',
      worktreeInstanceId: () => undefined,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      keepsRuntimePage: () => false
    })
    oraclePublisher.withMainSurfaces(1, { tabs: [], leaves: [] })
    oraclePublisher.refreshOwnedRows()
    expect(h.heldRows.get(h.localWs)).toEqual(oracleRows.get(h.localWs))
    expect(h.heldRows.get(h.runtimeWs)).toEqual(oracleRows.get(h.runtimeWs))

    // A second resumeAfterQuitAborted() with no new writes must be a no-op.
    const eventsAfterReconcile = h.windowEvents.length
    h.resetReplaceHeldRowsCalls()
    h.stream.resumeAfterQuitAborted()
    h.publisher.resumeAfterQuitAborted()
    await flushMicrotasks()
    expect(h.windowEvents.length).toBe(eventsAfterReconcile)
    expect(h.getReplaceHeldRowsCalls()).toBe(0)

    h.windowSub.unsubscribe()
    oracleSub.unsubscribe()
  })
})

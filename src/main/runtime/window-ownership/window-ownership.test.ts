import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { PersistedOwnershipWindowRecord } from '../../../shared/window-ownership/window-claim-restore'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { registerBrowserClientPageMemoryOwner } from '../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { fenceWindowSessionEntriesPatch } from './window-view-entries-fence'
import {
  fenceWindowSessionPatch,
  fenceWindowSessionStateSave,
  fenceWindowViewRecord
} from './window-view-save-fence'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)

function makeRow(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: REPO_A,
    hostId: HOST,
    path: id.split('::')[1] ?? '/work/a',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function createFakeHarness(options?: {
  rows?: Worktree[]
  openSucceeds?: boolean
  readySucceeds?: boolean
  failMoveForPty?: string
  heldInput?: Record<string, string>
  waitForInitialRows?: () => Promise<void>
}) {
  const rows = options?.rows ?? [makeRow(WS_1), makeRow(WS_2)]
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const holders = new Map<string, string>()
  const heldInputsWritten: { ptyId: string; toWindowKey: string; heldInput?: string }[] = []
  const publishedOwnerChanges: WorkspaceIdentity[][] = []
  const persistedPayloads = new Map<
    string,
    { payload: WindowOwnershipPayload; parentWindowKey?: string }
  >()
  const closedWindows: string[] = []
  const destroyedWindows: string[] = []
  const openRequests: { kind: string; windowKey: string; bounds?: unknown }[] = []
  const releaseRequests: { windowKey: string; workspaces: readonly WorkspaceIdentity[] }[] = []
  const releaseAborts: { windowKey: string; transferId: string }[] = []
  const moveFailures: { windowKey: string; workspaces: readonly WorkspaceIdentity[] }[] = []
  const movedNotices: {
    windowKey: string
    from: string
    to: string
    reason: string
    closedItem?: WindowClaim
  }[] = []
  const portCallbacks: {
    onMovePty?: (ptyId: string, toWindowKey: string) => void
    onPublishLayout?: (workspaces: readonly WorkspaceIdentity[]) => void
    onBroadcastChanged?: () => void
    onRequestRelease?: (windowKey: string) => void
  } = {}

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      openWindow: (req) => {
        if (options?.openSucceeds === false) {
          return false
        }
        openRequests.push({ kind: req.kind, windowKey: req.windowKey, bounds: req.bounds })
        liveWindows.add(req.windowKey)
        if (options?.readySucceeds !== false) {
          readyWindows.add(req.windowKey)
        }
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        destroyedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        closedWindows.push(key)
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (windowKey, request) => {
        portCallbacks.onRequestRelease?.(windowKey)
        releaseRequests.push({ windowKey, workspaces: request.workspaces })
        const heldInput = Object.fromEntries(
          Object.entries(options?.heldInput ?? {}).map(([ptyId, data]) => [
            ptyId,
            [{ data, inputKind: 'driving' as const }]
          ])
        )
        return { transferId: request.transferId, heldInput }
      },
      notifyReleaseAborted: (windowKey, transferId) => {
        releaseAborts.push({ windowKey, transferId })
      },
      broadcastChanged: () => {
        portCallbacks.onBroadcastChanged?.()
      },
      sendMoved: (windowKey, notice) => {
        movedNotices.push({
          windowKey,
          from: notice.fromWindowKey,
          to: notice.toWindowKey,
          reason: notice.reason
        })
      },
      sendMoveFailed: (windowKey, notice) => {
        moveFailures.push({ windowKey, workspaces: notice.workspaces })
      },
      getBounds: () => ({ x: 100, y: 120, width: 900, height: 700 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: (ptyId, targetWindowKey, heldInput) => {
        portCallbacks.onMovePty?.(ptyId, targetWindowKey)
        if (
          options?.failMoveForPty &&
          ptyId === options.failMoveForPty &&
          targetWindowKey !== MAIN_WINDOW_KEY
        ) {
          return false
        }
        holders.set(ptyId, targetWindowKey)
        heldInputsWritten.push({
          ptyId,
          toWindowKey: targetWindowKey,
          heldInput: heldInput?.map((segment) => segment.data).join('')
        })
        return true
      },
      bindPtyToWindow: (ptyId, ownerWindowKey) => {
        holders.set(ptyId, ownerWindowKey)
      },
      clearPtyHolder: (ptyId) => {
        holders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: (workspaces) => {
        portCallbacks.onPublishLayout?.(workspaces)
        publishedOwnerChanges.push([...workspaces])
      }
    },
    persistence: {
      setWindowPayload: (windowKey, payload, opts) => {
        persistedPayloads.set(windowKey, { payload, parentWindowKey: opts?.parentWindowKey })
      },
      clearWindowPayload: (windowKey) => {
        persistedPayloads.delete(windowKey)
      }
    },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: (hostId, repoId) => hostId === HOST && repoId === REPO_A,
      findWorkspaceRow: (hostId, workspaceKey) => {
        const row = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === workspaceKey)
        return row
          ? { exists: true, isArchived: row.isArchived, instanceId: row.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS_1 }),
      getMainActiveRepoId: () => REPO_A,
      ...(options?.waitForInitialRows ? { waitForInitialRows: options.waitForInitialRows } : {})
    }
  }

  const service = new WindowOwnershipService(ports)
  return {
    service,
    ports,
    liveWindows,
    readyWindows,
    holders,
    heldInputsWritten,
    publishedOwnerChanges,
    persistedPayloads,
    closedWindows,
    destroyedWindows,
    openRequests,
    releaseRequests,
    releaseAborts,
    moveFailures,
    movedNotices,
    portCallbacks
  }
}

describe('WindowOwnershipService invariants (§7.1 file 3)', () => {
  it('1. transfer commit is atomic: observers at each port call see either all-old or all-new', async () => {
    const h = createFakeHarness({ heldInput: { 'pty-1': 'ls\r' } })
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-2', ID_2)

    const observations: {
      stage: string
      owner1: string
      owner2: string
      claimCount: number
    }[] = []
    const record = (stage: string) => {
      observations.push({
        stage,
        owner1: h.service.ownerOf(ID_1),
        owner2: h.service.ownerOf(ID_2),
        claimCount: h.service.claimsSnapshot().claims.length
      })
    }

    h.portCallbacks.onRequestRelease = () => record('quiesce')
    h.portCallbacks.onMovePty = (ptyId) => record(`movePty:${ptyId}`)
    h.portCallbacks.onPublishLayout = () => record('publishLayout')
    h.portCallbacks.onBroadcastChanged = () => record('broadcastChanged')

    const result = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    const targetKey = result.windowKey

    // Before commit (during quiesce): all-old (both workspaces still owned by main, 0 committed claims).
    expect(observations[0]).toEqual({
      stage: 'quiesce',
      owner1: MAIN_WINDOW_KEY,
      owner2: MAIN_WINDOW_KEY,
      claimCount: 0
    })

    // During and after commit (every port call): all-new (both workspaces owned by targetKey, 1 claim).
    const commitObservations = observations.slice(1)
    expect(commitObservations.map((o) => o.stage)).toEqual([
      'movePty:pty-1',
      'movePty:pty-2',
      'publishLayout',
      'broadcastChanged'
    ])
    for (const obs of commitObservations) {
      expect(obs.owner1).toBe(targetKey)
      expect(obs.owner2).toBe(targetKey)
      expect(obs.claimCount).toBe(1)
    }

    // Held input was forwarded once to the moved PTY; every bound PTY holder matches ownerOf.
    expect(h.holders.get('pty-1')).toBe(targetKey)
    expect(h.holders.get('pty-2')).toBe(targetKey)
    expect(h.heldInputsWritten.find((w) => w.ptyId === 'pty-1')?.heldInput).toBe('ls\r')
  })

  it('2. target fails before ready: no holder/layout/release port was called and claim is gone', async () => {
    const h = createFakeHarness({ readySucceeds: false })
    h.service.bindPty('pty-1', ID_1)

    const result = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )

    expect(result).toEqual({ ok: false, code: 'target_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    expect(h.releaseRequests).toEqual([])
    expect(h.heldInputsWritten).toEqual([])
    expect(h.publishedOwnerChanges).toEqual([])
    expect(h.persistedPayloads.size).toBe(0)
    expect(h.destroyedWindows).toHaveLength(1)
    expect(h.holders.get('pty-1')).toBe(MAIN_WINDOW_KEY)
  })

  it('3. a holder move returning false rolls the commit back completely', async () => {
    const h = createFakeHarness({ failMoveForPty: 'pty-2' })
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-2', ID_2)

    const result = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )

    expect(result).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual([])
    // pty-1 was moved to the new window then rolled back to main.
    expect(h.holders.get('pty-1')).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-2')).toBe(MAIN_WINDOW_KEY)
    expect(h.publishedOwnerChanges).toEqual([])
    expect(h.moveFailures).toHaveLength(1)
    expect(h.releaseAborts).toHaveLength(1)
    expect(h.destroyedWindows).toHaveLength(1)
  })

  it('4. bindPty before and after a claim sets the holder to the owner in both orders (P3-F3)', async () => {
    const h = createFakeHarness()

    // Bind before claim -> starts on main, moves to popped-out window on claim.
    h.service.bindPty('pty-before', ID_1)
    expect(h.holders.get('pty-before')).toBe(MAIN_WINDOW_KEY)

    const result = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(h.holders.get('pty-before')).toBe(result.windowKey)

    // Bind after claim -> immediately bound to the popped-out owner window, never main.
    h.service.bindPty('pty-after', ID_1)
    expect(h.holders.get('pty-after')).toBe(result.windowKey)

    // Unbind clears holder and index.
    h.service.unbindPty('pty-after')
    expect(h.holders.has('pty-after')).toBe(false)
    expect(h.service.hasPtyBinding('pty-after')).toBe(false)
  })

  it('5. window close returns items to the parent owner (project window), not always main', async () => {
    const h = createFakeHarness()
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-2', ID_2)

    // Pop out project A -> owns WS_1 and WS_2.
    const projectRes = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(projectRes.ok).toBe(true)
    if (!projectRes.ok) {
      return
    }
    const projectWin = projectRes.windowKey

    // Pop out WS_1 from project window into a nested workspace window (N1).
    const wsRes = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(wsRes.ok).toBe(true)
    if (!wsRes.ok) {
      return
    }
    const wsWin = wsRes.windowKey

    expect(h.service.ownerOf(ID_1)).toBe(wsWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
    expect(h.holders.get('pty-1')).toBe(wsWin)

    // Closing the nested workspace window returns WS_1 to projectWin (its parent owner), NOT main.
    await h.service.handleWindowClosing(wsWin, { x: 10, y: 20, width: 800, height: 600 })
    expect(h.service.ownerOf(ID_1)).toBe(projectWin)
    expect(h.service.ownerOf(ID_2)).toBe(projectWin)
    expect(h.holders.get('pty-1')).toBe(projectWin)
  })

  it('6. restore reserves claims before first snapshot and drops claims of windows that did not open', async () => {
    const h = createFakeHarness()
    let resolveLoad!: (records: readonly PersistedOwnershipWindowRecord[]) => void
    const loadPromise = new Promise<readonly PersistedOwnershipWindowRecord[]>((resolve) => {
      resolveLoad = resolve
    })

    const ws1Claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const ws2Claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_2 }

    const restoreRun = h.service.beginRestore(loadPromise)
    resolveLoad([
      {
        windowKey: 'win-opened',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [ws1Claim],
          view: { activeWorkspace: { hostId: HOST, workspaceKey: WS_1 }, activeRepoId: null }
        }
      },
      {
        windowKey: 'win-failed',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [ws2Claim],
          view: { activeWorkspace: { hostId: HOST, workspaceKey: WS_2 }, activeRepoId: null }
        }
      }
    ])

    await h.service.ready
    await restoreRun

    // Reserved BEFORE any secondary window opens, so main's first snapshot skips both.
    expect(h.service.ownerOf(ID_1)).toBe('win-opened')
    expect(h.service.ownerOf(ID_2)).toBe('win-failed')

    // Only win-opened actually registered; win-failed never opened.
    h.liveWindows.add('win-opened')
    h.readyWindows.add('win-opened')
    await h.service.finishRestore(new Set([MAIN_WINDOW_KEY, 'win-opened']))

    expect(h.service.ownerOf(ID_1)).toBe('win-opened')
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
    expect(h.publishedOwnerChanges.at(-1)).toEqual([ID_2])
  })

  it('7. view-save fence drops non-owner workspaces and routes unkeyed selection per window (I5)', () => {
    const ownerMap = new Map<WorkspaceIdentity, string>([[ID_2, 'win-2']])
    const ownerOf = (ws: WorkspaceIdentity) => ownerMap.get(ws) ?? MAIN_WINDOW_KEY

    const stored: WorkspaceSessionState = {
      activeRepoId: REPO_A,
      activeWorkspaceKey: worktreeWorkspaceKey(WS_1),
      activeWorkspaceExecutionHostId: HOST,
      activeWorktreeId: WS_1,
      activeTabId: 'tab-1',
      tabsByWorktree: {
        [WS_1]: [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: WS_1,
            title: 'Main',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [WS_2]: [
          {
            id: 'tab-2',
            ptyId: 'pty-2',
            worktreeId: WS_2,
            title: 'Popout',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: 'leaf-1' },
          activeLeafId: 'leaf-1',
          expandedLeafId: null
        },
        'tab-2': {
          root: { type: 'leaf', leafId: 'leaf-2' },
          activeLeafId: 'leaf-2',
          expandedLeafId: null
        }
      },
      activeGroupIdByWorktree: { [WS_1]: 'group-1', [WS_2]: 'group-2' },
      activeTabIdByWorktree: { [WS_1]: 'tab-1', [WS_2]: 'tab-2' },
      lastVisitedAtByWorktreeId: { [WS_1]: 100, [WS_2]: 200 }
    }

    // Window 2 tries to save view record + session state touching BOTH WS_1 (main's) and WS_2 (win-2's) plus unkeyed fields.
    const viewRecord: WindowViewRecord = {
      workspaces: [WS_1, WS_2],
      groups: {
        [WS_1]: { 'group-1': { activeTabId: 'tampered', recentTabIds: [] } },
        [WS_2]: { 'group-2': { activeTabId: 'tab-2-new', recentTabIds: [] } }
      },
      panes: {
        'tab-1': { activeLeafId: 'tampered-leaf', expandedLeafId: null },
        'tab-2': { activeLeafId: 'leaf-2', expandedLeafId: 'leaf-2' }
      },
      scrollback: {
        'leaf-1': { buffer: 'tampered' },
        'leaf-2': { buffer: 'kept' }
      }
    }

    const fencedView = fenceWindowViewRecord(stored, viewRecord, HOST, 'win-2', ownerOf)
    expect(fencedView?.workspaces).toEqual([WS_2])
    expect(Object.keys(fencedView?.groups ?? {})).toEqual([WS_2])
    expect(Object.keys(fencedView?.panes ?? {})).toEqual(['tab-2'])
    expect(Object.keys(fencedView?.scrollback ?? {})).toEqual(['leaf-2'])

    // session:set from win-2 keeps WS_1's stored values and main's unkeyed selection, while extracting win-2's view.
    const fullSave = fenceWindowSessionStateSave(
      stored,
      {
        ...stored,
        activeWorkspaceKey: worktreeWorkspaceKey(WS_2),
        activeWorktreeId: WS_2,
        activeRepoId: 'repo-other',
        activeGroupIdByWorktree: { [WS_1]: 'tampered', [WS_2]: 'group-2-next' }
      },
      HOST,
      'win-2',
      ownerOf
    )
    expect(fullSave.state.activeWorkspaceKey).toBe(worktreeWorkspaceKey(WS_1))
    expect(fullSave.state.activeRepoId).toBe(REPO_A)
    expect(fullSave.state.activeGroupIdByWorktree).toEqual({
      [WS_1]: 'group-1',
      [WS_2]: 'group-2-next'
    })
    expect(fullSave.windowViewUpdate).toEqual({
      activeWorkspace: { hostId: HOST, workspaceKey: WS_2 },
      activeRepoId: 'repo-other'
    })

    // session:patch-entries from main drops WS_2 (now owned by win-2) while keeping WS_1 and unkeyed fields.
    const mainEntries = fenceWindowSessionEntriesPatch(
      stored,
      {
        fields: { activeWorktreeId: WS_1 },
        entries: {
          activeGroupIdByWorktree: {
            set: { [WS_1]: 'group-1-next', [WS_2]: 'stale-main-write' },
            remove: []
          }
        }
      },
      HOST,
      MAIN_WINDOW_KEY,
      ownerOf
    )
    expect(mainEntries.entriesPatch.fields.activeWorktreeId).toBe(WS_1)
    expect(mainEntries.entriesPatch.entries.activeGroupIdByWorktree).toEqual({
      set: { [WS_1]: 'group-1-next' },
      remove: []
    })
    expect(mainEntries.windowViewUpdate).toBeNull()

    // session:patch from win-2 strips unkeyed selection fields and preserves WS_1.
    const win2Patch = fenceWindowSessionPatch(
      stored,
      {
        activeWorktreeId: WS_2,
        activeGroupIdByWorktree: { [WS_1]: 'tampered', [WS_2]: 'group-2-v2' }
      },
      HOST,
      'win-2',
      ownerOf
    )
    expect(win2Patch.patch.activeWorktreeId).toBeUndefined()
    expect(win2Patch.patch.activeGroupIdByWorktree).toEqual({
      [WS_1]: 'group-1',
      [WS_2]: 'group-2-v2'
    })
    expect(win2Patch.windowViewUpdate).toEqual({
      activeWorkspace: { hostId: HOST, workspaceKey: WS_2 }
    })
  })

  it('8. window layout subscription sequence is gapless across an owner change and replyAfterCommit uses caller position', async () => {
    const owners = new Map<WorkspaceIdentity, string>()
    const ownerOf = (ws: WorkspaceIdentity) => owners.get(ws) ?? MAIN_WINDOW_KEY

    let session: WorkspaceSessionState = {
      activeRepoId: REPO_A,
      activeWorktreeId: WS_1,
      activeTabId: 'tab-1',
      terminalLayoutsByTabId: {},
      tabsByWorktree: {
        [WS_1]: [
          {
            id: 'tab-1',
            ptyId: 'pty-1',
            worktreeId: WS_1,
            title: 'WS1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [WS_2]: [
          {
            id: 'tab-2',
            ptyId: 'pty-2',
            worktreeId: WS_2,
            title: 'WS2',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      }
    }
    const writeListeners = new Set<
      (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
    >()
    const opListeners = new Set<(hostIds: readonly ExecutionHostId[] | null) => void>()
    const fakeStore = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => [HOST],
      onWorkspaceSessionWritten: (
        listener: (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
      ) => {
        writeListeners.add(listener)
        return () => {
          writeListeners.delete(listener)
        }
      },
      onWorkspaceSessionOperationEnded: (
        listener: (hostIds: readonly ExecutionHostId[] | null) => void
      ) => {
        opListeners.add(listener)
        return () => {
          opListeners.delete(listener)
        }
      }
    }

    let liveTitle1 = 'Initial 1'
    let liveTitle2 = 'Initial 2'
    const stream = new WorkspaceLayoutStream({
      store: () => fakeStore,
      homeHostId: () => HOST,
      liveTitle: (ptyId) => (ptyId === 'pty-1' ? liveTitle1 : ptyId === 'pty-2' ? liveTitle2 : null)
    })

    const mainEvents: WorkspaceLayoutStreamEvent[] = []
    const win2Events: WorkspaceLayoutStreamEvent[] = []
    const globalEvents: WorkspaceLayoutStreamEvent[] = []

    const mainSub = stream.subscribeForWindow({
      windowKey: MAIN_WINDOW_KEY,
      shareOf: (key) =>
        ownerOf(workspaceIdentityOf(HOST, key)) === MAIN_WINDOW_KEY
          ? { kind: 'all' }
          : { kind: 'none' },
      onEvent: (event) => mainEvents.push(event)
    })
    const win2Sub = stream.subscribeForWindow({
      windowKey: 'win-2',
      shareOf: (key) =>
        ownerOf(workspaceIdentityOf(HOST, key)) === 'win-2' ? { kind: 'all' } : { kind: 'none' },
      onEvent: (event) => win2Events.push(event)
    })
    const globalSub = stream.subscribe((event) => globalEvents.push(event))

    // Initial snapshots: main sees both WS_1 and WS_2 at seq 0; win-2 sees neither at seq 0.
    expect(mainSub.seq).toBe(0)
    expect(mainSub.snapshot.map((s) => s.key).sort()).toEqual([WS_1, WS_2])
    expect(win2Sub.seq).toBe(0)
    expect(win2Sub.snapshot).toEqual([])

    // Title change on WS_1 advances only main (seq 1); win-2 gets 0 frames.
    const reply1 = await stream.replyAfterCommit(async () => {
      liveTitle1 = 'Main Title 1'
      stream.markLiveTitlesDirty('pty-1')
      return { ok: true }
    }, MAIN_WINDOW_KEY)
    expect(reply1.frameSeq).toBe(1)
    expect(mainEvents).toHaveLength(1)
    expect(mainEvents[0].seq).toBe(1)
    expect(win2Events).toHaveLength(0)

    // Move WS_2 from main -> win-2 and publish owner change.
    owners.set(ID_2, 'win-2')
    stream.publishOwnerChange([ID_2])

    // Main gets removed for WS_2 at seq 2 (gapless: 0 -> 1 -> 2).
    expect(mainEvents).toHaveLength(2)
    expect(mainEvents[1].seq).toBe(2)
    expect(mainEvents[1].type === 'records' && mainEvents[1].workspaces).toEqual([
      { key: WS_2, change: 'removed' }
    ])

    // win-2 gets full layout for WS_2 at seq 1 (gapless: 0 -> 1).
    expect(win2Events).toHaveLength(1)
    expect(win2Events[0].seq).toBe(1)
    expect(
      win2Events[0].type === 'records' &&
        win2Events[0].workspaces.length === 1 &&
        win2Events[0].workspaces[0].change === 'layout' &&
        win2Events[0].workspaces[0].key === WS_2
    ).toBe(true)

    // Non-window subscriber receives an empty change list.
    const lastGlobal = globalEvents.at(-1)
    expect(lastGlobal?.type === 'records' && lastGlobal.workspaces.length === 0).toBe(true)

    // Mutate WS_2 from win-2: win-2 advances to seq 2, main gets 0 frames (stays at seq 2).
    const replyWin2 = await stream.replyAfterCommit(async () => {
      liveTitle2 = 'Win2 Title'
      stream.markLiveTitlesDirty('pty-2')
      return { ok: true }
    }, 'win-2')
    expect(replyWin2.frameSeq).toBe(2)
    expect(win2Events).toHaveLength(2)
    expect(win2Events[1].seq).toBe(2)
    expect(mainEvents).toHaveLength(2)

    // Mutate WS_2 from main (non-owner): reply names main's own seq (still 2), while win-2 advances to 3.
    const replyMainForWs2 = await stream.replyAfterCommit(async () => {
      liveTitle2 = 'Win2 Title Updated'
      stream.markLiveTitlesDirty('pty-2')
      return { ok: true }
    }, MAIN_WINDOW_KEY)
    expect(replyMainForWs2.frameSeq).toBe(2)
    expect(mainEvents).toHaveLength(2)
    expect(win2Events).toHaveLength(3)
    expect(win2Events[2].seq).toBe(3)

    // Verify gapless strictly-increasing local sequences on both windows.
    expect(mainEvents.map((e) => e.seq)).toEqual([1, 2])
    expect(win2Events.map((e) => e.seq)).toEqual([1, 2, 3])

    mainSub.unsubscribe()
    win2Sub.unsubscribe()
    globalSub.unsubscribe()
  })

  it('10. a user release or close keeps a window whose This-device page has unsaved edits; teardown does not', async () => {
    const h = createFakeHarness({ heldInput: { 'pty-1': 'ls\r' } })
    h.service.bindPty('pty-1', ID_1)
    const claimed = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    const win = claimed.ok ? claimed.windowKey : ''
    h.ports.windows.getRendererId = (key) => (key === win ? 7 : null)
    const unregister = registerBrowserClientPageMemoryOwner({
      ownsGuest: () => false,
      canFree: () => false,
      free: async () => false,
      wake: () => null,
      hasUnsavedPageInRenderer: (rendererId) => rendererId === 7
    })
    try {
      await h.service.release(win)
      expect(await h.service.handleWindowClosing(win, null)).toBe(false)
      expect(h.service.ownerOf(ID_1)).toBe(win)
      expect(h.holders.get('pty-1')).toBe(win)
      expect(h.closedWindows).toEqual([])
      expect(h.moveFailures.map((failure) => failure.windowKey)).toEqual([win, win])
      // Input typed during the refused move still reaches the terminal.
      expect(h.heldInputsWritten.slice(1)).toEqual([
        { ptyId: 'pty-1', toWindowKey: win, heldInput: 'ls\r' },
        { ptyId: 'pty-1', toWindowKey: win, heldInput: 'ls\r' }
      ])
      await h.service.handleWindowUnregistered(win)
      expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    } finally {
      unregister()
    }
  })

  it('9. project restore awaits initial rows before ready resolves so main never draws restored project workspaces (F2)', async () => {
    const rows: Worktree[] = []
    let resolveRows!: () => void
    const rowsLoaded = new Promise<void>((resolve) => {
      resolveRows = resolve
    })
    const h = createFakeHarness({
      rows,
      waitForInitialRows: () => rowsLoaded
    })

    const restoreRun = h.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-project',
          kind: 'project',
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project', hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: REPO_A }
          }
        }
      ])
    )

    let readyResolved = false
    void h.service.ready.then(() => {
      readyResolved = true
    })

    // Before the initial rows scan resolves, main's first snapshot is still held on `ready`.
    await Promise.resolve()
    await Promise.resolve()
    expect(readyResolved).toBe(false)

    rows.push(makeRow(WS_1), makeRow(WS_2))
    resolveRows()
    await h.service.ready
    await restoreRun

    expect(readyResolved).toBe(true)
    expect(h.service.ownerOf(ID_1)).toBe('win-project')
    expect(h.service.ownerOf(ID_2)).toBe('win-project')
  })
})

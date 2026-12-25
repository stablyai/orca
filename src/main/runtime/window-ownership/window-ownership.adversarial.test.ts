// REVIEW-55819 adversarial tests. Each case ends by asserting the I1/I2/I3 invariants `violations` checks.
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWorkspaceMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import type { PersistedOwnershipWindowRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  claimedBotHomesOf,
  hasMembershipClaim,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { desiredOwners } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  OwnershipMoveFailedNotice,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { fenceWindowSessionStateSave } from './window-view-save-fence'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const WS_B = `${REPO_B}::/work/b1`
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)
const ID_B = workspaceIdentityOf(HOST, WS_B)

function row(id: string, repoId = REPO_A): Worktree {
  return {
    id,
    repoId,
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
    lastActivityAt: 0
  }
}

type PendingRelease = {
  readonly windowKey: string
  readonly request: OwnershipReleaseRequest
  readonly answer: (response: OwnershipReleaseResponse | null) => void
}

function harness(initialRows: Worktree[] = [row(WS_1), row(WS_2), row(WS_B, REPO_B)]) {
  const rows = [...initialRows]
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const holders = new Map<string, string>()
  const written: { ptyId: string; text: string }[] = []
  const aborts: string[] = []
  const abortsByWindow: { windowKey: string; transferId: string }[] = []
  const moveFailed: { windowKey: string; notice: OwnershipMoveFailedNotice }[] = []
  const closed: string[] = []
  const pendingReleases: PendingRelease[] = []
  /** 'auto' answers at once with no held input; 'manual' parks the request for the test to answer. */
  let releaseMode: 'auto' | 'manual' = 'auto'
  let openMainWindowBehavior: (() => Promise<boolean> | boolean) | undefined
  let isReadyBehavior: ((key: string) => boolean) | undefined
  let waitUntilReadyBehavior: ((key: string) => Promise<boolean>) | undefined
  const opened: string[] = []

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key),
      isReady: (key) => (isReadyBehavior ? isReadyBehavior(key) : live.has(key)),
      openMainWindow: () =>
        openMainWindowBehavior ? openMainWindowBehavior() : (live.add(MAIN_WINDOW_KEY), true),
      openWindow: (req) => {
        live.add(req.windowKey)
        opened.push(req.windowKey)
        return true
      },
      waitUntilReady: async (key) =>
        waitUntilReadyBehavior ? waitUntilReadyBehavior(key) : live.has(key),
      destroyWindow: (key) => void live.delete(key),
      closeWindow: (key) => {
        closed.push(key)
        live.delete(key)
      },
      focusWindow: () => true,
      requestRelease: (windowKey, request) =>
        releaseMode === 'auto'
          ? Promise.resolve({ transferId: request.transferId, heldInput: {} })
          : new Promise((resolve) => {
              pendingReleases.push({ windowKey, request, answer: resolve })
            }),
      notifyReleaseAborted: (windowKey, transferId) => {
        aborts.push(transferId)
        abortsByWindow.push({ windowKey, transferId })
      },
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: (windowKey, notice) => {
        moveFailed.push({ windowKey, notice })
      },
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: (ptyId, target, heldInput) => {
        if (target !== MAIN_WINDOW_KEY && !live.has(target)) {
          return false
        }
        holders.set(ptyId, target)
        if (heldInput && heldInput.length > 0) {
          written.push({ ptyId, text: heldInput.map((segment) => segment.data).join('') })
        }
        return true
      },
      bindPtyToWindow: (ptyId, owner) => void holders.set(ptyId, owner),
      clearPtyHolder: (ptyId) => void holders.delete(ptyId)
    },
    layout: { publishOwnerChange: () => {} },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([
          projectIdentityOf(HOST, REPO_A),
          projectIdentityOf(HOST, REPO_B)
        ]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: (hostId, key) => {
        const found = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === key)
        return found ? { exists: true, isArchived: false } : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  }
  const service = new WindowOwnershipService(ports)

  /** I1: owners match claims. I2: claims and live windows match, once each. I3: PTY holders match owners.
   *  Call where no transfer is mid-commit; returns the violations instead of throwing. */
  const violations = (): string[] => {
    const out: string[] = []
    const { claims } = service.claimsSnapshot()
    const seenItems = new Map<string, string>()
    for (const entry of claims) {
      if (!live.has(entry.windowKey)) {
        out.push(`I2: window ${label(entry.windowKey)} holds claims but is not live`)
      }
      for (const claim of entry.claims) {
        const item = claimItemIdentity(claim)
        if (seenItems.has(item)) {
          out.push(`I2: ${item} claimed twice`)
        }
        seenItems.set(item, entry.windowKey)
      }
    }
    for (const key of live) {
      if (key !== MAIN_WINDOW_KEY && !claims.some((entry) => entry.windowKey === key)) {
        out.push(`I2: live window ${label(key)} has no claim`)
      }
    }
    const roots = hasMembershipClaim(claims)
      ? resolveWorkspaceMembershipRoots({ rows }, claimedBotHomesOf(claims))
      : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
    const desired = desiredOwners(claims, rows, roots)
    for (const r of rows) {
      const ws = workspaceIdentityOf(HOST, r.id)
      const want = desired.get(ws) ?? MAIN_WINDOW_KEY
      const got = service.ownerOf(ws)
      if (want !== got) {
        out.push(`I1: ${r.id} owner is ${label(got)} but claims say ${label(want)}`)
      }
    }
    for (const [ptyId, holder] of holders) {
      const ws = service.workspaceOfPty(ptyId)
      if (ws && service.ownerOf(ws) !== holder) {
        out.push(`I3: ${ptyId} held by ${label(holder)}, owner ${label(service.ownerOf(ws))}`)
      }
    }
    return out
  }
  const label = (key: string): string =>
    key === MAIN_WINDOW_KEY ? 'main' : `win#${opened.indexOf(key) + 1 || key}`

  return {
    service,
    rows,
    live,
    holders,
    written,
    aborts,
    abortsByWindow,
    moveFailed,
    closed,
    pendingReleases,
    opened,
    violations,
    setOpenMainWindow: (fn: (() => Promise<boolean> | boolean) | undefined) => {
      openMainWindowBehavior = fn
    },
    setIsReady: (fn: ((key: string) => boolean) | undefined) => {
      isReadyBehavior = fn
    },
    setWaitUntilReady: (fn: ((key: string) => Promise<boolean>) | undefined) => {
      waitUntilReadyBehavior = fn
    },
    manualRelease: () => {
      releaseMode = 'manual'
    },
    autoRelease: () => {
      releaseMode = 'auto'
    }
  }
}

const wsClaim = (workspaceKey: string): WindowClaim => ({
  kind: 'workspace',
  hostId: HOST,
  workspaceKey
})
const tick = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve()
  }
}
const answer = (pending: PendingRelease, heldInput: Record<string, string> = {}): void =>
  pending.answer({
    transferId: pending.request.transferId,
    heldInput: Object.fromEntries(
      Object.entries(heldInput).map(([ptyId, data]) => [
        ptyId,
        [{ data, inputKind: 'driving' as const }]
      ])
    )
  })

describe('REVIEW-55819 adversarial: one owner per workspace at every step', () => {
  it('two moves of the same workspace: the second is refused busy and the first lands', async () => {
    const h = harness()
    h.manualRelease()
    const first = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    const second = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(second).toEqual({ ok: false, code: 'busy' })
    answer(h.pendingReleases[0])
    expect((await first).ok).toBe(true)
    expect(h.violations()).toEqual([])
  })

  it('two moves of DIFFERENT workspaces in the same quiesce window both keep their claim', async () => {
    const h = harness()
    h.manualRelease()
    const first = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'agent' })
    const second = h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'agent' })
    await tick()
    expect(h.pendingReleases).toHaveLength(2)
    answer(h.pendingReleases[0])
    answer(h.pendingReleases[1])
    expect((await first).ok).toBe(true)
    expect((await second).ok).toBe(true)
    expect(h.violations()).toEqual([])
  })

  it('a move interleaved with its source window closing: the move commits first', async () => {
    const h = harness()
    const popped = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const source = popped.ok ? popped.windowKey : ''
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    const closing = h.service.handleWindowClosing(source, null)
    await tick()
    expect(h.pendingReleases).toHaveLength(2)
    answer(h.pendingReleases[0]) // the move's release
    await move
    answer(h.pendingReleases[1]) // the close's release
    await closing
    expect(h.violations()).toEqual([])
  })

  it('a move interleaved with its source window closing: the close commits first', async () => {
    const h = harness()
    const popped = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const source = popped.ok ? popped.windowKey : ''
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    const closing = h.service.handleWindowClosing(source, null)
    await tick()
    answer(h.pendingReleases[1])
    await closing
    h.live.delete(source) // the adapter destroys the window once the close transfer settles
    answer(h.pendingReleases[0])
    await tick()
    // Closing moved WS_1 back to main, so the re-planned move now quiesces main before commit.
    expect(h.pendingReleases).toHaveLength(3)
    expect(h.pendingReleases[2].windowKey).toBe(MAIN_WINDOW_KEY)
    answer(h.pendingReleases[2], { 'pty-1': 'typed-in-main-after-close' })
    await move
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'typed-in-main-after-close' }])
    expect(h.violations()).toEqual([])
  })

  it('an unrelated window crashing during a move does not come back as a claim', async () => {
    const h = harness()
    const other = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const crashed = other.ok ? other.windowKey : ''
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    await tick()
    h.live.delete(crashed)
    await h.service.handleWindowUnregistered(crashed)
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    answer(h.pendingReleases[0])
    const moved = await move
    expect(moved.ok).toBe(true)
    expect(h.violations()).toEqual([])
    // And the service is not wedged: the surviving window can still be closed.
    h.autoRelease()
    const survivor = moved.ok ? moved.windowKey : ''
    await h.service.handleWindowClosing(survivor, null)
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
  })

  it('after an unrelated window crashes during a move the service is not wedged: the surviving window can still be closed', async () => {
    const h = harness()
    const other = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const crashed = other.ok ? other.windowKey : ''
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    await tick()
    h.live.delete(crashed)
    await h.service.handleWindowUnregistered(crashed)
    answer(h.pendingReleases[0])
    const moved = await move
    h.autoRelease()
    await h.service.handleWindowClosing(moved.ok ? moved.windowKey : '', null)
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual([])
  })

  it('a live source whose release times out aborts the move, keeps ownership, and reports failure', async () => {
    const h = harness()
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    h.pendingReleases[0].answer(null) // the adapter's timeout while source is still live
    const moved = await move
    expect(moved).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.holders.get('pty-1')).toBe(MAIN_WINDOW_KEY)
    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
    expect(h.moveFailed).toHaveLength(1)
    expect(h.moveFailed[0]?.windowKey).toBe(MAIN_WINDOW_KEY)
    expect(h.violations()).toEqual([])
  })

  it('source release timeout or incomplete draft flush during release/close keeps the source window open and returns held keys', async () => {
    const h = harness()
    h.service.bindPty('pty-1', ID_1)
    const popped = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(popped.ok).toBe(true)
    const sourceKey = popped.ok ? popped.windowKey : ''

    // 1. Draft flush over budget on Move back keeps the source window open and delivers held keys back to it.
    h.manualRelease()
    const releasePromise = h.service.release(sourceKey)
    await tick()
    expect(h.pendingReleases).toHaveLength(1)
    h.pendingReleases[0].answer({
      transferId: h.pendingReleases[0].request.transferId,
      heldInput: { 'pty-1': [{ data: 'unflushed-keys', inputKind: 'driving' }] },
      flushIncomplete: true
    })
    await releasePromise

    expect(h.closed).toEqual([])
    expect(h.live.has(sourceKey)).toBe(true)
    expect(h.service.ownerOf(ID_1)).toBe(sourceKey)
    expect(h.holders.get('pty-1')).toBe(sourceKey)
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'unflushed-keys' }])
    expect(h.aborts).toContain(h.pendingReleases[0].request.transferId)
    expect(h.moveFailed.some((entry) => entry.windowKey === sourceKey)).toBe(true)

    // 2. Release timeout during window close returns false so the close interceptor keeps the source window open.
    const closePromise = h.service.handleWindowClosing(sourceKey, null)
    await tick()
    expect(h.pendingReleases).toHaveLength(2)
    h.pendingReleases[1].answer(null)
    const transferred = await closePromise

    expect(transferred).toBe(false)
    expect(h.closed).toEqual([])
    expect(h.live.has(sourceKey)).toBe(true)
    expect(h.service.ownerOf(ID_1)).toBe(sourceKey)
    expect(h.violations()).toEqual([])
  })

  it('destination not ready when reopening main on release keeps the source window open and reports failure', async () => {
    const h = harness()
    h.service.bindPty('pty-1', ID_1)
    const popped = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(popped.ok).toBe(true)
    const sourceKey = popped.ok ? popped.windowKey : ''

    // Main is closed; first attempt opens main but its load fails (registered/live without layout subscription).
    h.live.delete(MAIN_WINDOW_KEY)
    h.setOpenMainWindow(() => {
      h.live.add(MAIN_WINDOW_KEY)
      return true
    })
    h.setIsReady((key) => key !== MAIN_WINDOW_KEY && h.live.has(key))
    h.setWaitUntilReady(async () => false)

    await h.service.release(sourceKey)

    expect(h.closed).toEqual([])
    expect(h.live.has(sourceKey)).toBe(true)
    expect(h.service.ownerOf(ID_1)).toBe(sourceKey)
    expect(h.holders.get('pty-1')).toBe(sourceKey)
    expect(h.moveFailed).toHaveLength(1)
    expect(h.moveFailed[0]?.windowKey).toBe(sourceKey)

    // Retry while main is registered (live) but still has no layout subscription must also refuse and keep source open.
    await h.service.release(sourceKey)

    expect(h.closed).toEqual([])
    expect(h.live.has(sourceKey)).toBe(true)
    expect(h.service.ownerOf(ID_1)).toBe(sourceKey)
    expect(h.holders.get('pty-1')).toBe(sourceKey)
    expect(h.moveFailed).toHaveLength(2)
    expect(h.moveFailed[1]?.windowKey).toBe(sourceKey)
    expect(h.violations()).toEqual([])
  })

  it('the target dies during quiesce: keys the source already held are not lost', async () => {
    const h = harness()
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    h.live.delete(h.opened[0]) // target crashes while the source is flushing
    answer(h.pendingReleases[0], { 'pty-1': 'typed-during-quiesce' })
    expect(await move).toEqual({ ok: false, code: 'target_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.aborts).toHaveLength(1)
    // The source renderer emptied its buffer into the reply; only main can still deliver it.
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'typed-during-quiesce' }])
  })

  it('quit in the middle of a move leaves one owner and matching holders', async () => {
    const h = harness()
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    h.service.freezeForQuit()
    answer(h.pendingReleases[0])
    await move
    expect(h.violations()).toEqual([])
  })
})

describe('REVIEW-55819 adversarial: restore', () => {
  const projectRecord = (windowKey: string): PersistedOwnershipWindowRecord => ({
    windowKey,
    kind: 'project',
    payload: {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [{ kind: 'project', hostId: HOST, repoId: REPO_A }],
      view: { activeWorkspace: null, activeRepoId: REPO_A }
    }
  })

  it('a project window restored before the worktree rows load ends up owning its workspaces', async () => {
    const h = harness([]) // the window list is read before the first worktree scan
    await h.service.beginRestore(Promise.resolve([projectRecord('win-project')]))
    // Rows arrive before the restored window has opened.
    h.rows.push(row(WS_1), row(WS_2))
    await h.service.reconcileMembershipNow()
    // The window opens, then the launcher finishes the restore.
    h.live.add('win-project')
    await h.service.finishRestore()
    expect(h.service.ownerOf(ID_1)).toBe('win-project')
    expect(h.service.ownerOf(ID_2)).toBe('win-project')
  })

  it('a pop-out during that restore gap is not refused for an unrelated window', async () => {
    const h = harness([])
    await h.service.beginRestore(Promise.resolve([projectRecord('win-project')]))
    h.rows.push(row(WS_1), row(WS_2), row(WS_B, REPO_B))
    const moved = await h.service.claim(wsClaim(WS_B), 'new-window', { cause: 'user' })
    expect(moved.ok).toBe(true)
    expect(h.service.ownerOf(ID_B)).not.toBe(MAIN_WINDOW_KEY)
  })

  it('cancelling quit during an unfinished startup restore preserves reserved un-restored claims until finishRestore', async () => {
    const h = harness([row(WS_1), row(WS_2)])
    await h.service.beginRestore(Promise.resolve([projectRecord('win-project')]))

    h.service.freezeForQuit()
    h.service.resumeAfterQuitAborted()
    await h.service.waitForOwnershipSettled()

    // Reserved claim for win-project must not be dropped before appWindowList finishes restoring it.
    expect(h.service.claimsSnapshot().claims.map((entry) => entry.windowKey)).toEqual([
      'win-project'
    ])
    expect(h.service.ownerOf(ID_1)).toBe('win-project')

    // Once win-project finishes opening and finishRestore runs, ownership stays intact.
    h.live.add('win-project')
    await h.service.finishRestore()
    expect(h.service.ownerOf(ID_1)).toBe('win-project')
  })
})

describe('REVIEW-55819 adversarial: view-save fence', () => {
  it('a secondary window full save does not rewrite keyed fields of workspaces it does not own', () => {
    const base: WorkspaceSessionState = {
      activeRepoId: REPO_A,
      activeWorktreeId: WS_1,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }
    const visit = {
      url: 'https://example.test/main',
      normalizedUrl: 'https://example.test/main',
      title: 'main',
      lastVisitedAt: 1,
      visitCount: 1
    }
    const stored: WorkspaceSessionState = {
      ...base,
      markdownFrontmatterVisible: { 'file-in-ws1': true },
      browserUrlHistory: [visit]
    }
    // win-2 owns WS_2 only; its copy of the partition is older than main's.
    const incoming: WorkspaceSessionState = {
      ...base,
      markdownFrontmatterVisible: {},
      browserUrlHistory: []
    }
    const ownerOf = (ws: WorkspaceIdentity): string => (ws === ID_2 ? 'win-2' : MAIN_WINDOW_KEY)
    const { state } = fenceWindowSessionStateSave(stored, incoming, HOST, 'win-2', ownerOf)
    expect(state.markdownFrontmatterVisible).toEqual({ 'file-in-ws1': true })
    expect(state.browserUrlHistory).toEqual([visit])
  })
})

describe('REVIEW-55993: a quiesced source whose change did not commit is told to stop holding', () => {
  it('the target project window dies during the reconcile handshake', async () => {
    const h = harness([row(WS_1)])
    const popped = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const projectWindow = popped.ok ? popped.windowKey : ''
    // An agent adds a worktree with a terminal; main draws it until the reconcile moves it.
    h.rows.push(row(WS_2))
    h.service.bindPty('pty-2', ID_2)
    h.manualRelease()
    const reconcile = h.service.reconcileMembershipNow()
    await tick()
    expect(h.pendingReleases.map((p) => p.windowKey)).toEqual([MAIN_WINDOW_KEY])
    h.live.delete(projectWindow) // crashes while main is flushing
    answer(h.pendingReleases[0], { 'pty-2': 'typed' })
    await reconcile
    expect(h.service.ownerOf(ID_2)).toBe(MAIN_WINDOW_KEY)
    expect(h.written).toEqual([{ ptyId: 'pty-2', text: 'typed' }])
    // Main still owns WS_2, so its renderer must be released from the hold it took.
    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
  })

  it('partial commit: one quiesced workspace commits while a sibling target dies', async () => {
    const h = harness([row(WS_1), row(WS_B, REPO_B)])
    const popA = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    const popB = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_B },
      'new-window',
      { cause: 'user' }
    )
    const winA = popA.ok ? popA.windowKey : ''
    const winB = popB.ok ? popB.windowKey : ''

    const wsB2 = `${REPO_B}::/b2`
    const idB2 = workspaceIdentityOf(HOST, wsB2)
    h.rows.push(row(WS_2, REPO_A), row(wsB2, REPO_B))
    h.service.bindPty('pty-a2', ID_2)
    h.service.bindPty('pty-b2', idB2)
    h.manualRelease()

    const reconcile = h.service.reconcileMembershipNow()
    await tick()
    expect(h.pendingReleases).toHaveLength(1)
    expect(h.pendingReleases[0].windowKey).toBe(MAIN_WINDOW_KEY)
    expect(new Set(h.pendingReleases[0].request.workspaces)).toEqual(new Set([ID_2, idB2]))

    // Target winB dies during handshake while winA stays live.
    h.live.delete(winB)
    answer(h.pendingReleases[0], { 'pty-a2': 'to-a', 'pty-b2': 'stay-main' })
    await reconcile

    expect(h.service.ownerOf(ID_2)).toBe(winA)
    expect(h.service.ownerOf(idB2)).toBe(MAIN_WINDOW_KEY)
    expect(h.written).toEqual([
      { ptyId: 'pty-a2', text: 'to-a' },
      { ptyId: 'pty-b2', text: 'stay-main' }
    ])
    // Main got moved for ID_2 AND releaseAborted for the transfer so idB2's hold is released.
    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
  })

  it('workspace vanishes during handshake and release times out: source still gets releaseAborted', async () => {
    const h = harness([row(WS_1)])
    await h.service.claim({ kind: 'project', hostId: HOST, repoId: REPO_A }, 'new-window', {
      cause: 'user'
    })
    h.rows.push(row(WS_2))
    h.service.bindPty('pty-2', ID_2)
    h.manualRelease()

    const reconcile = h.service.reconcileMembershipNow()
    await tick()
    expect(h.pendingReleases).toHaveLength(1)
    // Workspace disappears before commit AND release times out (null).
    h.rows.pop()
    h.pendingReleases[0].answer(null)
    await reconcile

    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
  })

  it('commit failure via movePtyToWindow rollback aborts quiesced holds and delivers held input', async () => {
    const h = harness([row(WS_1)])
    let failNonMainMoves = false
    const origMove = h.service['ports'].ptys.movePtyToWindow
    h.service.setPorts({
      ptys: {
        ...h.service['ports'].ptys,
        movePtyToWindow: (ptyId, targetWindowKey, heldInput) => {
          if (failNonMainMoves && targetWindowKey !== MAIN_WINDOW_KEY) {
            return false
          }
          return origMove(ptyId, targetWindowKey, heldInput)
        }
      }
    })
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()

    const claim = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    failNonMainMoves = true
    answer(h.pendingReleases[0], { 'pty-1': 'keep-me' })
    expect(await claim).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'keep-me' }])
    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
  })

  it('re-quiesce round 1 source whose target dies before round 2 commits gets releaseAborted', async () => {
    const h = harness([row(WS_1), row(WS_2)])
    const w1 = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const win1 = w1.ok ? w1.windowKey : ''
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()

    // Move WS_1 from win1 to a new window (round 0 quiesces win1), while win1 simultaneously closes back to main.
    const move = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    const close = h.service.handleWindowClosing(win1, null)
    await tick()
    const newTargetKey = h.opened.at(-1)!
    // Close commits first -> WS_1 returns to main.
    answer(h.pendingReleases[1])
    await close
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    // Round 0 of `move` finishes -> commit re-plans main -> newTargetKey -> round 1 quiesces main!
    answer(h.pendingReleases[0])
    await tick()
    expect(h.pendingReleases).toHaveLength(3)
    expect(h.pendingReleases[2].windowKey).toBe(MAIN_WINDOW_KEY)

    // Before round 1 finishes, the new target crashes! Move fails target_failed and main must abort.
    h.live.delete(newTargetKey)
    answer(h.pendingReleases[2], { 'pty-1': 'after-close' })
    expect(await move).toEqual({ ok: false, code: 'target_failed' })
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'after-close' }])
    expect(h.aborts).toContain(h.pendingReleases[2].request.transferId)
  })

  it('unexpected throw during commit still delivers held input and sends releaseAborted', async () => {
    const h = harness([row(WS_1)])
    let throwInCatalog = false
    const origCatalog = h.service['ports'].catalog
    h.service.setPorts({
      catalog: {
        ...origCatalog,
        getMembershipInput: () => {
          if (throwInCatalog) {
            throw new Error('catalog exploded')
          }
          return origCatalog.getMembershipInput()
        }
      }
    })
    h.service.bindPty('pty-1', ID_1)
    h.manualRelease()

    const claim = h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    await tick()
    expect(h.pendingReleases).toHaveLength(1)

    throwInCatalog = true
    answer(h.pendingReleases[0], { 'pty-1': 'survive-throw' })
    await expect(claim).rejects.toThrow('catalog exploded')
    expect(h.written).toEqual([{ ptyId: 'pty-1', text: 'survive-throw' }])
    expect(h.aborts).toEqual([h.pendingReleases[0].request.transferId])
  })

  it('multi-source quiesce allocates distinct transferIds per source window and aborts each with its own id', async () => {
    const h = harness([row(WS_1), row(WS_2)])
    const pop1 = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const pop2 = await h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    const win1 = pop1.ok ? pop1.windowKey : ''
    const win2 = pop2.ok ? pop2.windowKey : ''
    h.service.bindPty('pty-1', ID_1)
    h.service.bindPty('pty-2', ID_2)
    h.manualRelease()

    const move = h.service.claimBatch([wsClaim(WS_1), wsClaim(WS_2)], 'new-window', {
      cause: 'user'
    })
    await tick()

    expect(h.pendingReleases).toHaveLength(2)
    const rel1 = h.pendingReleases.find((r) => r.windowKey === win1)!
    const rel2 = h.pendingReleases.find((r) => r.windowKey === win2)!
    expect(rel1).toBeDefined()
    expect(rel2).toBeDefined()
    expect(rel1.request.transferId).not.toBe(rel2.request.transferId)

    const targetKey = h.opened.at(-1)!
    h.live.delete(targetKey)
    answer(rel1, { 'pty-1': 'from-1' })
    answer(rel2, { 'pty-2': 'from-2' })
    expect(await move).toEqual({ ok: false, code: 'target_failed' })
    expect(h.abortsByWindow).toEqual(
      expect.arrayContaining([
        { windowKey: win1, transferId: rel1.request.transferId },
        { windowKey: win2, transferId: rel2.request.transferId }
      ])
    )
    expect(h.abortsByWindow).toHaveLength(2)
  })
})

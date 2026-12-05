import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { folderWorkspaceRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowOwnershipPayload,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { runReopenLastClosedWindow } from './window-ownership-reopen'
import { WindowOwnershipState } from './window-ownership-state'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const REPO_B = 'repo-b'
const WS_1 = `${REPO_A}::/tmp/ws1`
const WS_2 = `${REPO_A}::/tmp/ws2`
const WS_3 = `${REPO_B}::/tmp/ws3`
const WS_ARCHIVED = `${REPO_A}::/tmp/ws-archived`
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)
const ID_3 = workspaceIdentityOf(HOST, WS_3)

function makeRow(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: REPO_A,
    hostId: HOST,
    path: id.split('::')[1] ?? '/tmp/ws',
    head: 'abc',
    branch: 'main',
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

function createHarness(rows: Worktree[], projects: readonly string[] = [REPO_A, REPO_B]) {
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const persisted = new Map<string, WindowOwnershipPayload>()
  const openedBounds: { windowKey: string; bounds?: unknown }[] = []
  let batchTitleCalls = 0

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      isFocused: (key) => key === MAIN_WINDOW_KEY,
      openWindow: (req) => {
        liveWindows.add(req.windowKey)
        readyWindows.add(req.windowKey)
        openedBounds.push({ windowKey: req.windowKey, bounds: req.bounds })
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (_windowKey, request) => ({
        transferId: request.transferId,
        heldInput: {}
      }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => ({ x: 100, y: 120, width: 900, height: 700 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: {
      publishOwnerChange: (_workspaces: readonly WorkspaceIdentity[]) => {}
    },
    persistence: {
      setWindowPayload: (key, payload) => {
        persisted.set(key, payload)
      },
      clearWindowPayload: (key) => {
        persisted.delete(key)
      }
    },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(projects.map((repoId) => projectIdentityOf(HOST, repoId))),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: (hostId, repoId) => hostId === HOST && projects.includes(repoId),
      findWorkspaceRow: (hostId, workspaceKey) => {
        const row = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === workspaceKey)
        return row
          ? { exists: true, isArchived: row.isArchived, instanceId: row.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS_1 }),
      getMainActiveRepoId: () => REPO_A,
      describeClaimTitles: (claims) => {
        batchTitleCalls += 1
        return claims.map((claim) =>
          claim.kind === 'project'
            ? claim.repoId
            : claim.kind === 'bot'
              ? claim.botId
              : claim.workspaceKey
        )
      }
    }
  }

  return {
    service: new WindowOwnershipService(ports),
    liveWindows,
    openedBounds,
    getBatchTitleCalls: () => batchTitleCalls
  }
}

describe('WindowOwnershipService Move-to-Window destinations and reopen invariants', () => {
  it('lists only destinations accepted by O1 across main, popped-out, nested, and project states', async () => {
    const h = createHarness([
      makeRow(WS_1, { repoId: REPO_A }),
      makeRow(WS_2, { repoId: REPO_A }),
      makeRow(WS_3, { repoId: REPO_B }),
      makeRow(WS_ARCHIVED, { repoId: REPO_A, isArchived: true })
    ])

    const ws1Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_1 }
    const ws2Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_2 }
    const ws3Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_3 }
    const archivedClaim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_ARCHIVED }
    const missingClaim = {
      kind: 'workspace' as const,
      hostId: HOST,
      workspaceKey: `${REPO_A}::/tmp/missing`
    }
    const folderProjectClaim = {
      kind: 'project' as const,
      hostId: HOST,
      repoId: folderWorkspaceRepoId('folder-group-1')
    }

    // Archived, nonexistent, and folder-project claims offer no window actions.
    expect(h.service.listMoveDestinations(archivedClaim)).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: false,
      destinations: []
    })
    expect(h.service.listMoveDestinations(missingClaim)).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: false,
      destinations: []
    })
    expect(h.service.listMoveDestinations(folderProjectClaim)).toEqual({
      currentOwnerWindowKey: MAIN_WINDOW_KEY,
      canOpenInNewWindow: false,
      destinations: []
    })

    // Pop out WS_3 and REPO_B into separate windows so refused single-claim windows exist.
    const ws3Pop = await h.service.claim(ws3Claim, 'new-window', { cause: 'user', select: true })
    expect(ws3Pop.ok).toBe(true)
    if (!ws3Pop.ok) {
      throw new Error('expected ws3 pop-out to succeed')
    }
    const ws3Win = ws3Pop.windowKey

    const repoBPop = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_B },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(repoBPop.ok).toBe(true)
    if (!repoBPop.ok) {
      throw new Error('expected repo B pop-out to succeed')
    }
    const repoBWin = repoBPop.windowKey

    // 1) WS_1 in Main: canOpenInNewWindow is true, destinations is empty (no duplicate New Window, refused windows hidden).
    const inMain = h.service.listMoveDestinations(ws1Claim)
    expect(inMain.currentOwnerWindowKey).toBe(MAIN_WINDOW_KEY)
    expect(inMain.canOpenInNewWindow).toBe(true)
    expect(inMain.destinations).toEqual([])
    const ws1Pop = await h.service.claim(ws1Claim, 'new-window', { cause: 'user', select: true })
    expect(ws1Pop.ok).toBe(true)
    const ws1Win = h.service.ownerOf(ID_1)
    expect(ws1Win).not.toBe(MAIN_WINDOW_KEY)

    // 2) WS_1 in its own workspace window: Main Window (via release) is listed and accepted; refused windows hidden.
    const inOwnWindow = h.service.listMoveDestinations(ws1Claim)
    expect(inOwnWindow.currentOwnerWindowKey).toBe(ws1Win)
    expect(inOwnWindow.canOpenInNewWindow).toBe(false)
    expect(inOwnWindow.destinations).toEqual([
      {
        kind: 'main',
        windowKey: MAIN_WINDOW_KEY,
        label: 'Main Window',
        action: 'release',
        releaseWindowKey: ws1Win
      }
    ])
    for (const dest of inOwnWindow.destinations) {
      await h.service.release(dest.releaseWindowKey, ws1Claim)
      expect(h.service.ownerOf(ID_1)).toBe(dest.windowKey)
    }
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    // 3) Pop out REPO_A: WS_2 belongs to REPO_A's project window; canOpenInNewWindow is true and no duplicate destinations.
    const repoAPop = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(repoAPop.ok).toBe(true)
    if (!repoAPop.ok) {
      throw new Error('expected repo A pop-out to succeed')
    }
    const repoAWin = repoAPop.windowKey
    expect(h.service.ownerOf(ID_2)).toBe(repoAWin)

    const inProjectWin = h.service.listMoveDestinations(ws2Claim)
    expect(inProjectWin.currentOwnerWindowKey).toBe(repoAWin)
    expect(inProjectWin.canOpenInNewWindow).toBe(true)
    expect(inProjectWin.destinations).toEqual([])
    const nestedPop = await h.service.claim(ws2Claim, 'new-window', { cause: 'user', select: true })
    expect(nestedPop.ok).toBe(true)
    if (!nestedPop.ok) {
      throw new Error('expected nested ws2 pop-out to succeed')
    }
    const ws2Win = nestedPop.windowKey

    // 4) Nested WS_2 popped out of REPO_A: release returns it to REPO_A's project window, never Main/ws3Win/repoBWin.
    const nestedDestinations = h.service.listMoveDestinations(ws2Claim)
    expect(nestedDestinations.currentOwnerWindowKey).toBe(ws2Win)
    expect(nestedDestinations.canOpenInNewWindow).toBe(false)
    expect(nestedDestinations.destinations).toEqual([
      {
        kind: 'project',
        windowKey: repoAWin,
        label: REPO_A,
        action: 'release',
        releaseWindowKey: ws2Win
      }
    ])
    expect(
      nestedDestinations.destinations.some(
        (d) => d.windowKey === ws3Win || d.windowKey === repoBWin
      )
    ).toBe(false)
    for (const dest of nestedDestinations.destinations) {
      await h.service.release(dest.releaseWindowKey, ws2Claim)
      expect(h.service.ownerOf(ID_2)).toBe(dest.windowKey)
    }
    expect(h.service.ownerOf(ID_2)).toBe(repoAWin)
    expect(h.service.ownerOf(ID_3)).toBe(ws3Win)
  })

  it('resolves open window titles in one batch scan and ignores view updates for structural state changes', async () => {
    const h = createHarness([makeRow(WS_1), makeRow(WS_2)])
    const ws1Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_1 }
    const repoPop = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user', select: true }
    )
    const wsPop = await h.service.claim(ws1Claim, 'new-window', { cause: 'user', select: true })
    expect(repoPop.ok && wsPop.ok).toBe(true)

    const beforeCalls = h.getBatchTitleCalls()
    const listed = h.service.listWindows()
    expect(listed.windows.length).toBe(3)
    expect(h.getBatchTitleCalls() - beforeCalls).toBe(1)

    let structuralChanges = 0
    const unsub = h.service.onStateChanged(() => {
      structuralChanges += 1
    })
    if (repoPop.ok) {
      h.service.updateWindowView(repoPop.windowKey, {
        activeWorkspace: { hostId: HOST, workspaceKey: WS_2 },
        activeRepoId: REPO_A
      })
    }
    unsub()
    expect(structuralChanges).toBe(0)
  })

  it('reopenLastClosedWindow restores every claim of the closed window with saved bounds', async () => {
    const h = createHarness([makeRow(WS_1), makeRow(WS_2)])
    const ws1Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_1 }
    const ws2Claim = { kind: 'workspace' as const, hostId: HOST, workspaceKey: WS_2 }

    const opened = await h.service.claim(ws1Claim, 'new-window', { cause: 'user', select: true })
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      throw new Error('expected pop-out to succeed')
    }
    const savedBounds = { x: 140, y: 160, width: 960, height: 700 }
    await h.service.handleWindowClosing(opened.windowKey, savedBounds)
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.hasLastClosedWindow()).toBe(true)

    const reopened = await h.service.reopenLastClosedWindow()
    expect(reopened?.ok).toBe(true)
    expect(h.service.hasLastClosedWindow()).toBe(false)
    if (reopened?.ok) {
      expect(h.service.ownerOf(ID_1)).toBe(reopened.windowKey)
      expect(
        h.openedBounds.find((entry) => entry.windowKey === reopened.windowKey)?.bounds
      ).toEqual(savedBounds)
    }

    // Prove multi-claim closed window records restore every claim, not only claims[0].
    const multiState = new WindowOwnershipState()
    multiState.rememberClosedWindow([ws1Claim, ws2Claim], savedBounds)
    const hMulti = createHarness([makeRow(WS_1), makeRow(WS_2)])
    const reopenedMulti = await runReopenLastClosedWindow({
      state: multiState,
      groups: hMulti.service.groups,
      claim: (item, target, bounds) =>
        hMulti.service.claim(item, target, {
          cause: 'user',
          select: true,
          ...(bounds !== undefined ? { bounds } : {})
        })
    })
    expect(reopenedMulti?.ok).toBe(true)
    expect(multiState.lastClosedWindow).toBeNull()
    expect(hMulti.service.ownerOf(ID_1)).not.toBe(MAIN_WINDOW_KEY)
    expect(hMulti.service.ownerOf(ID_2)).not.toBe(MAIN_WINDOW_KEY)
  })
})

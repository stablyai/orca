import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowOwnershipService } from './window-ownership'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const FLOATING_ID = workspaceIdentityOf(HOST, FLOATING_TERMINAL_WORKTREE_ID)
const FLOATING_CLAIM: WindowClaim = {
  kind: 'workspace',
  hostId: HOST,
  workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
}

function makeRow(id: string): Worktree {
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
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

function createHarness() {
  const rows = [makeRow(WS_1), makeRow(WS_2)]
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const closedWindows: string[] = []
  const ptyHolders = new Map<string, string>()

  const service = new WindowOwnershipService({
    windows: {
      isLive: (windowKey) => liveWindows.has(windowKey),
      isReady: (windowKey) => liveWindows.has(windowKey),
      openWindow: (req) => {
        liveWindows.add(req.windowKey)
        return true
      },
      waitUntilReady: async (windowKey) => liveWindows.has(windowKey),
      destroyWindow: (windowKey) => {
        liveWindows.delete(windowKey)
      },
      closeWindow: (windowKey) => {
        liveWindows.delete(windowKey)
        closedWindows.push(windowKey)
      },
      focusWindow: () => true,
      requestRelease: async (_windowKey, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: (ptyId, targetWindowKey) => {
        ptyHolders.set(ptyId, targetWindowKey)
        return true
      },
      bindPtyToWindow: (ptyId, ownerWindowKey) => {
        ptyHolders.set(ptyId, ownerWindowKey)
      },
      clearPtyHolder: (ptyId) => {
        ptyHolders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: () => {}
    },
    persistence: {
      setWindowPayload: () => {},
      clearWindowPayload: () => {}
    },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: (_hostId, repoId) => repoId === REPO_A,
      findWorkspaceRow: (hostId, workspaceKey) => {
        if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
          return { exists: hostId === HOST, isArchived: false, isFloating: true }
        }
        const row = rows.find((r) => r.id === workspaceKey && r.hostId === hostId)
        return { exists: Boolean(row), isArchived: false }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })

  return { service, liveWindows, closedWindows, ptyHolders }
}

describe('W11 floating-terminal ownership transfers', () => {
  it('moves floating terminal between main, secondary windows, and back without closing windows or losing its PTY holder', async () => {
    const { service, closedWindows, ptyHolders } = createHarness()
    service.bindPty('pty-float', FLOATING_ID)
    expect(service.ownerOf(FLOATING_ID)).toBe(MAIN_WINDOW_KEY)
    expect(ptyHolders.get('pty-float')).toBe(MAIN_WINDOW_KEY)

    // Pop out WS_1 -> win1 and WS_2 -> win2
    const win1 = await service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user', select: true }
    )
    const win2 = await service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_2 },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(win1.ok && win2.ok).toBe(true)
    if (!win1.ok || !win2.ok) {
      return
    }

    // Open floating terminal in win1 -> attaches as secondary claim, preserves win1's activeWorkspace view
    const claim1 = await service.claim(
      FLOATING_CLAIM,
      { windowKey: win1.windowKey },
      {
        cause: 'user',
        select: false
      }
    )
    expect(claim1).toEqual({ ok: true, windowKey: win1.windowKey })
    expect(service.ownerOf(FLOATING_ID)).toBe(win1.windowKey)
    expect(ptyHolders.get('pty-float')).toBe(win1.windowKey)
    expect(service.activeWorkspaceOf(win1.windowKey)?.workspaceKey).toBe(WS_1)

    // Open floating terminal in win2 -> moves from win1 to win2 without closing win1
    const claim2 = await service.claim(
      FLOATING_CLAIM,
      { windowKey: win2.windowKey },
      {
        cause: 'user',
        select: false
      }
    )
    expect(claim2).toEqual({ ok: true, windowKey: win2.windowKey })
    expect(service.ownerOf(FLOATING_ID)).toBe(win2.windowKey)
    expect(ptyHolders.get('pty-float')).toBe(win2.windowKey)
    expect(closedWindows).toEqual([])
    expect(service.activeWorkspaceOf(win2.windowKey)?.workspaceKey).toBe(WS_2)

    // Open floating terminal in main -> releases secondary claim from win2 without closing win2
    await service.release(win2.windowKey, FLOATING_CLAIM)
    expect(service.ownerOf(FLOATING_ID)).toBe(MAIN_WINDOW_KEY)
    expect(ptyHolders.get('pty-float')).toBe(MAIN_WINDOW_KEY)
    expect(closedWindows).toEqual([])
  })

  it('returns floating terminal to main when its holding secondary window closes', async () => {
    const { service, ptyHolders } = createHarness()
    service.bindPty('pty-float', FLOATING_ID)
    const win1 = await service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(win1.ok).toBe(true)
    if (!win1.ok) {
      return
    }

    await service.claim(
      FLOATING_CLAIM,
      { windowKey: win1.windowKey },
      { cause: 'user', select: false }
    )
    expect(service.ownerOf(FLOATING_ID)).toBe(win1.windowKey)

    await service.handleWindowClosing(win1.windowKey, null)
    expect(service.ownerOf(FLOATING_ID)).toBe(MAIN_WINDOW_KEY)
    expect(ptyHolders.get('pty-float')).toBe(MAIN_WINDOW_KEY)
  })
})

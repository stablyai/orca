import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipPayload
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const WS_1 = `${REPO_A}::/ws1`
const ID_1 = workspaceIdentityOf(HOST, WS_1)

function makeRow(id: string): Worktree {
  return {
    id,
    repoId: REPO_A,
    hostId: HOST,
    path: id.split('::')[1] ?? '/ws',
    head: 'abc',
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

function createHarness() {
  const rows = [makeRow(WS_1)]
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const readyWindows = new Set<string>([MAIN_WINDOW_KEY])
  const closedWindows: string[] = []
  const openRequests: { kind: string; windowKey: string; bounds?: unknown }[] = []
  const movedNotices: {
    windowKey: string
    from: string
    to: string
    reason: string
    closedItem?: WindowClaim
  }[] = []
  const persistedPayloads = new Map<string, WindowOwnershipPayload>()

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => readyWindows.has(key),
      openWindow: (req) => {
        openRequests.push({ kind: req.kind, windowKey: req.windowKey, bounds: req.bounds })
        liveWindows.add(req.windowKey)
        readyWindows.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => readyWindows.has(key),
      destroyWindow: (key) => {
        liveWindows.delete(key)
        readyWindows.delete(key)
      },
      closeWindow: (key) => {
        closedWindows.push(key)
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
      sendMoved: (windowKey, notice) => {
        movedNotices.push({
          windowKey,
          from: notice.fromWindowKey,
          to: notice.toWindowKey,
          reason: notice.reason,
          ...(notice.closedItem ? { closedItem: notice.closedItem } : {})
        })
      },
      sendMoveFailed: () => {},
      getBounds: () => ({ x: 100, y: 120, width: 900, height: 700 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: { publishOwnerChange: () => {} },
    persistence: {
      setWindowPayload: (windowKey, payload) => {
        persistedPayloads.set(windowKey, payload)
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
      getMainActiveRepoId: () => REPO_A
    }
  }

  const service = new WindowOwnershipService(ports)
  return { service, ports, liveWindows, readyWindows, closedWindows, openRequests, movedNotices }
}

describe('WindowOwnershipService close/release/reopen invariants (U2)', () => {
  it('release notifies the receiving window with closedItem and reopenLastClosedWindow restores saved bounds', async () => {
    const h = createHarness()
    const claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const opened = await h.service.claim(claim, 'new-window', { cause: 'user' })
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    const wsWin = opened.windowKey
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)

    await h.service.release(wsWin)
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)
    expect(h.closedWindows).toContain(wsWin)
    const receivingNotice = h.movedNotices.find(
      (n) => n.windowKey === MAIN_WINDOW_KEY && n.from === wsWin && n.to === MAIN_WINDOW_KEY
    )
    expect(receivingNotice).toEqual({
      windowKey: MAIN_WINDOW_KEY,
      from: wsWin,
      to: MAIN_WINDOW_KEY,
      reason: 'release',
      closedItem: claim
    })

    const reopened = await h.service.reopenLastClosedWindow()
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) {
      return
    }
    expect(h.service.ownerOf(ID_1)).toBe(reopened.windowKey)
    expect(h.openRequests.at(-1)).toEqual({
      kind: 'workspace',
      windowKey: reopened.windowKey,
      bounds: { x: 100, y: 120, width: 900, height: 700 }
    })

    expect(await h.service.reopenLastClosedWindow()).toEqual({ ok: false, code: 'none' })
  })

  it('release reopens and awaits closed main before committing (F1/F8) and skips lastClosedWindow on commit failure (F6)', async () => {
    const h = createHarness()
    const events: string[] = []
    let resolveMainReady!: (ready: boolean) => void
    const mainReadyGate = new Promise<boolean>((resolve) => {
      resolveMainReady = resolve
    })
    h.service.setPorts({
      windows: {
        ...h.ports.windows,
        openMainWindow: () => {
          events.push('openMainWindow')
          h.liveWindows.add(MAIN_WINDOW_KEY)
          return true
        },
        waitUntilReady: async (key) => {
          if (key === MAIN_WINDOW_KEY) {
            events.push('waitUntilReady:main:start')
            const ready = await mainReadyGate
            if (ready) {
              h.readyWindows.add(MAIN_WINDOW_KEY)
            }
            events.push('waitUntilReady:main:done')
            return ready
          }
          return h.readyWindows.has(key)
        },
        sendMoved: (windowKey, notice) => {
          events.push(`sendMoved:${windowKey}:${notice.reason}`)
          h.ports.windows.sendMoved(windowKey, notice)
        }
      }
    })

    const claim: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
    const opened = await h.service.claim(claim, 'new-window', { cause: 'user' })
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    const wsWin = opened.windowKey
    h.liveWindows.delete(MAIN_WINDOW_KEY)
    h.readyWindows.delete(MAIN_WINDOW_KEY)
    events.length = 0

    const releasePromise = h.service.release(wsWin)
    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual(['openMainWindow', 'waitUntilReady:main:start'])
    expect(h.service.ownerOf(ID_1)).toBe(wsWin)

    resolveMainReady(true)
    await releasePromise
    expect(events).toEqual([
      'openMainWindow',
      'waitUntilReady:main:start',
      'waitUntilReady:main:done',
      `sendMoved:${MAIN_WINDOW_KEY}:release`
    ])
    expect(h.service.ownerOf(ID_1)).toBe(MAIN_WINDOW_KEY)

    // F6: when release fails to commit (PTY holder move fails), lastClosedWindow must not be overwritten.
    const hFail = createHarness()
    const openedFail = await hFail.service.claim(claim, 'new-window', { cause: 'user' })
    expect(openedFail.ok).toBe(true)
    if (!openedFail.ok) {
      return
    }
    hFail.service.bindPty('pty-fail', ID_1)
    hFail.service.setPorts({
      ptys: {
        ...hFail.ports.ptys,
        movePtyToWindow: (ptyId) => ptyId !== 'pty-fail'
      }
    })
    await hFail.service.release(openedFail.windowKey)
    expect(hFail.service.ownerOf(ID_1)).toBe(openedFail.windowKey)
    expect(hFail.service.takeLastClosedWindow()).toBeNull()
  })
})

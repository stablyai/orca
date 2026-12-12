import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  type OwnershipAgentLaunchAck,
  type OwnershipAgentLaunchRequest
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import {
  createWorkspaceAgentLaunchRouter,
  type WorkspaceAgentLaunchTargetWindow
} from './workspace-agent-launch-router'

const HOST = LOCAL_EXECUTION_HOST_ID
const REPO_ID = 'repo-a'
const WS_KEY = `${REPO_ID}::/tmp/ws-1`
const WS_ID = workspaceIdentityOf(HOST, WS_KEY)

type FakeWindowRecord = {
  readonly windowKey: string
  readonly webContentsId: number
  readonly emitter: EventEmitter
  destroyed: boolean
  readonly received: OwnershipAgentLaunchRequest[]
  onDeliver: (request: OwnershipAgentLaunchRequest) => void
  readonly handle: WorkspaceAgentLaunchTargetWindow
}

function makeLaunchRequest(
  requestId: string,
  workspaceKey = WS_KEY,
  hostId: ExecutionHostId = HOST
): OwnershipAgentLaunchRequest {
  return {
    requestId,
    workspace: { hostId, workspaceKey },
    payload: {
      kind: 'work-item-direct',
      repoId: REPO_ID,
      agent: 'claude',
      route: 'terminal-tui',
      prompt: 'Fix the failing build',
      promptDelivery: 'draft',
      launchSource: 'new_workspace_composer'
    }
  }
}

function createOwnershipHarness() {
  const rows: Worktree[] = [
    {
      id: WS_KEY,
      repoId: REPO_ID,
      hostId: HOST,
      path: '/tmp/ws-1',
      head: 'abc123',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false,
      displayName: 'ws-1',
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
  ]
  const windows = new Map<string, FakeWindowRecord>()
  const releaseGateByWindow = new Map<string, { resolve: () => void }>()
  let nextWebContentsId = 100
  let mainOpenEnabled = true
  let onWindowCreated: ((win: FakeWindowRecord) => void) | null = null

  const makeWindow = (windowKey: string): FakeWindowRecord => {
    const emitter = new EventEmitter()
    const webContentsId = nextWebContentsId++
    const received: OwnershipAgentLaunchRequest[] = []
    const record: FakeWindowRecord = {
      windowKey,
      webContentsId,
      emitter,
      destroyed: false,
      received,
      onDeliver: () => {},
      handle: {
        webContentsId,
        isDestroyed: () => record.destroyed,
        send: (channel, payload) => {
          if (record.destroyed || channel !== OWNERSHIP_LAUNCH_AGENT_CHANNEL) {
            throw new Error('Window destroyed')
          }
          received.push(payload)
          record.onDeliver(payload)
        },
        onceGone: (listener) => {
          emitter.once('gone', listener)
          return () => emitter.off('gone', listener)
        }
      }
    }
    windows.set(windowKey, record)
    onWindowCreated?.(record)
    return record
  }

  const mainWin = makeWindow(MAIN_WINDOW_KEY)

  const ownership = new WindowOwnershipService({
    catalog: {
      getMembershipInput: () => ({ rows: [...rows], lineage: [], crossStoreLineage: new Map() }),
      hasProject: (hostId, repoId) => hostId === HOST && repoId === REPO_ID,
      findWorkspaceRow: (hostId, workspaceKey) => {
        const found = rows.find((r) => r.hostId === hostId && r.id === workspaceKey)
        return found
          ? { exists: true, isArchived: found.isArchived === true, instanceId: found.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null,
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set()
      })
    },
    windows: {
      isLive: (windowKey) => {
        const win = windows.get(windowKey)
        return Boolean(win && !win.destroyed)
      },
      isReady: (windowKey) => {
        const win = windows.get(windowKey)
        return Boolean(win && !win.destroyed)
      },
      isFocused: () => false,
      openMainWindow: async () => {
        if (!mainOpenEnabled) {
          return false
        }
        const existing = windows.get(MAIN_WINDOW_KEY)
        if (!existing || existing.destroyed) {
          makeWindow(MAIN_WINDOW_KEY)
        }
        return true
      },
      openWindow: (req) => {
        makeWindow(req.windowKey)
        return true
      },
      waitUntilReady: async (windowKey) => {
        const win = windows.get(windowKey)
        return Boolean(win && !win.destroyed)
      },
      destroyWindow: (windowKey) => {
        const win = windows.get(windowKey)
        if (win) {
          win.destroyed = true
          win.emitter.emit('gone')
        }
      },
      closeWindow: (windowKey) => {
        const win = windows.get(windowKey)
        if (win) {
          win.destroyed = true
          win.emitter.emit('gone')
        }
      },
      focusWindow: () => true,
      requestRelease: async (windowKey, request) => {
        const gate = releaseGateByWindow.get(windowKey)
        if (gate) {
          await new Promise<void>((resolve) => {
            const prev = gate.resolve
            gate.resolve = () => {
              prev()
              resolve()
            }
          })
        }
        return { transferId: request.transferId, heldInput: {} }
      },
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () =>
        [...windows.values()].filter((w) => !w.destroyed).map((w) => w.windowKey)
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    persistence: {
      setWindowPayload: () => {},
      clearWindowPayload: () => {}
    }
  })

  const router = createWorkspaceAgentLaunchRouter({
    ownerOf: (ws: WorkspaceIdentity) => ownership.ownerOf(ws),
    isWindowClosing: (windowKey) => ownership.isWindowClosing(windowKey),
    waitForOwnershipSettled: () => ownership.waitForOwnershipSettled(),
    resolveWindow: (windowKey) => {
      const win = windows.get(windowKey)
      return win && !win.destroyed ? win.handle : null
    },
    openMainWindow: async () => {
      if (!mainOpenEnabled) {
        return false
      }
      const existing = windows.get(MAIN_WINDOW_KEY)
      if (!existing || existing.destroyed) {
        makeWindow(MAIN_WINDOW_KEY)
      }
      return true
    },
    waitUntilWindowReady: async (windowKey) => {
      const win = windows.get(windowKey)
      return Boolean(win && !win.destroyed)
    }
  })

  const autoAck = (
    win: FakeWindowRecord,
    respond: (request: OwnershipAgentLaunchRequest) => OwnershipAgentLaunchAck
  ): void => {
    win.onDeliver = (request) => {
      queueMicrotask(() => {
        router.handleRendererReply(win.webContentsId, respond(request))
      })
    }
  }

  return {
    ownership,
    router,
    windows,
    mainWin,
    makeWindow,
    autoAck,
    setMainOpenEnabled: (enabled: boolean) => {
      mainOpenEnabled = enabled
    },
    setOnWindowCreated: (listener: ((win: FakeWindowRecord) => void) | null) => {
      onWindowCreated = listener
    },
    holdReleaseFor: (windowKey: string): (() => void) => {
      let done = false
      const gate = { resolve: () => {} }
      releaseGateByWindow.set(windowKey, gate)
      return () => {
        if (done) {
          return
        }
        done = true
        releaseGateByWindow.delete(windowKey)
        gate.resolve()
      }
    }
  }
}

describe('workspace agent launch router (cross-window ownership invariants)', () => {
  it('routes to the current project owner window and enforces exactly-once across retries and concurrent duplicates', async () => {
    const h = createOwnershipHarness()
    const claim: WindowClaim = { kind: 'project', hostId: HOST, repoId: REPO_ID }
    const claimed = await h.ownership.claim(claim, 'new-window', { cause: 'user' })
    expect(claimed.ok).toBe(true)
    const projectWindowKey = claimed.ok ? claimed.windowKey : ''
    expect(h.ownership.ownerOf(WS_ID)).toBe(projectWindowKey)

    const projectWin = h.windows.get(projectWindowKey)!
    const executedByRequest = new Map<string, number>()
    h.autoAck(projectWin, (req) => {
      executedByRequest.set(req.requestId, (executedByRequest.get(req.requestId) ?? 0) + 1)
      return { requestId: req.requestId, ok: true }
    })

    // First delivery routes to the project window.
    const first = await h.router.dispatch(makeLaunchRequest('req-1'))
    expect(first).toEqual({ ok: true, windowKey: projectWindowKey })
    expect(executedByRequest.get('req-1')).toBe(1)
    expect(h.mainWin.received).toHaveLength(0)

    // Retry with same requestId after ownership moves back to main must NOT re-launch anywhere.
    await h.ownership.release(projectWindowKey)
    expect(h.ownership.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
    const retry = await h.router.dispatch(makeLaunchRequest('req-1'))
    expect(retry).toEqual({ ok: true, windowKey: projectWindowKey, alreadyHandled: true })
    expect(executedByRequest.get('req-1')).toBe(1)
    expect(h.mainWin.received).toHaveLength(0)

    // Concurrent duplicate dispatches for one requestId coalesce to a single delivery.
    let mainExecutions = 0
    h.autoAck(h.mainWin, (req) => {
      mainExecutions += 1
      return { requestId: req.requestId, ok: true }
    })
    const [a, b] = await Promise.all([
      h.router.dispatch(makeLaunchRequest('req-concurrent')),
      h.router.dispatch(makeLaunchRequest('req-concurrent'))
    ])
    expect(a).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(b).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(mainExecutions).toBe(1)
  })

  it('lands in the new owner (main) when the popped-out owner window is closing during hand-off', async () => {
    const h = createOwnershipHarness()
    const claimed = await h.ownership.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_ID },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    const projectWindowKey = claimed.ok ? claimed.windowKey : ''
    const projectWin = h.windows.get(projectWindowKey)!

    // Hold the close quiesce so the project window is actively in state.closingWindows.
    const releaseClose = h.holdReleaseFor(projectWindowKey)
    const closingPromise = h.ownership.handleWindowClosing(projectWindowKey, null)
    expect(h.ownership.isWindowClosing(projectWindowKey)).toBe(true)

    h.autoAck(h.mainWin, (req) => ({ requestId: req.requestId, ok: true }))
    const launchPromise = h.router.dispatch(makeLaunchRequest('req-closing'))

    releaseClose()
    await closingPromise

    const result = await launchPromise
    expect(result).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(projectWin.received).toHaveLength(0)
    expect(h.mainWin.received.map((r) => r.requestId)).toEqual(['req-closing'])
  })

  it('re-routes to the new owner when the target window dies mid-delivery before acknowledging', async () => {
    const h = createOwnershipHarness()
    const claimed = await h.ownership.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_ID },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    const projectWindowKey = claimed.ok ? claimed.windowKey : ''
    const projectWin = h.windows.get(projectWindowKey)!

    // Project window crashes/closes right when it receives the launch before replying.
    projectWin.onDeliver = () => {
      projectWin.destroyed = true
      projectWin.emitter.emit('gone')
      void h.ownership.handleWindowUnregistered(projectWindowKey)
    }
    h.autoAck(h.mainWin, (req) => ({ requestId: req.requestId, ok: true }))

    const result = await h.router.dispatch(makeLaunchRequest('req-abrupt-close'))
    expect(result).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(h.mainWin.received.map((r) => r.requestId)).toEqual(['req-abrupt-close'])
  })

  it('re-routes to the new owner when the workspace moves during hand-off and the prior owner replies not_owner', async () => {
    const h = createOwnershipHarness()
    const projectClaim = await h.ownership.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_ID },
      'new-window',
      { cause: 'user' }
    )
    expect(projectClaim.ok).toBe(true)
    const projectWindowKey = projectClaim.ok ? projectClaim.windowKey : ''
    const projectWin = h.windows.get(projectWindowKey)!

    let workspaceWindowKey = ''
    let movePromise: Promise<unknown> | null = null
    h.setOnWindowCreated((newWin) => {
      h.autoAck(newWin, (r) => ({ requestId: r.requestId, ok: true }))
    })
    projectWin.onDeliver = (req) => {
      // Workspace pops out to its own window right as the launch arrives at the project window.
      movePromise = h.ownership
        .claim({ kind: 'workspace', hostId: HOST, workspaceKey: WS_KEY }, 'new-window', {
          cause: 'user'
        })
        .then((res) => {
          if (res.ok) {
            workspaceWindowKey = res.windowKey
          }
        })
      queueMicrotask(() => {
        h.router.handleRendererReply(projectWin.webContentsId, {
          requestId: req.requestId,
          ok: false,
          code: 'not_owner'
        })
      })
    }

    const result = await h.router.dispatch(makeLaunchRequest('req-moved'))
    await movePromise
    expect(workspaceWindowKey).not.toBe('')
    expect(result).toEqual({ ok: true, windowKey: workspaceWindowKey })
    expect(h.windows.get(workspaceWindowKey)!.received.map((r) => r.requestId)).toEqual([
      'req-moved'
    ])
  })

  it('fails visibly when no live owner exists and allows a later retry once an owner is available', async () => {
    const h = createOwnershipHarness()
    h.mainWin.destroyed = true
    h.setMainOpenEnabled(false)

    const failed = await h.router.dispatch(makeLaunchRequest('req-unavailable'))
    expect(failed).toEqual({
      ok: false,
      code: 'owner_unavailable',
      windowKey: MAIN_WINDOW_KEY
    })

    // Once main can reopen, retrying the previously failed requestId succeeds.
    h.setMainOpenEnabled(true)
    const reopened = h.makeWindow(MAIN_WINDOW_KEY)
    h.autoAck(reopened, (req) => ({ requestId: req.requestId, ok: true }))

    const recovered = await h.router.dispatch(makeLaunchRequest('req-unavailable'))
    expect(recovered).toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(reopened.received.map((r) => r.requestId)).toEqual(['req-unavailable'])
  })
})

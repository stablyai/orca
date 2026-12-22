import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { WindowOwnershipService } from './window-ownership'
import type { MainOwnershipReleaseResponse, WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

function harness() {
  const context = testContext()
  const built = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS }
  ])
  const [a, b, c] = [0, 1, 2].map((index) => built.results[index]!.tabId!)
  if (!a || !b || !c) {
    throw new Error('expected three terminal tabs')
  }
  let model: WorkspaceLayoutModel = built.model
  let save: Promise<void> = Promise.resolve()
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const crashed = new Set<string>()
  const rendererIds = new Map<string, number>([[MAIN_WINDOW_KEY, 1]])
  let nextRendererId = 2
  const holders = new Map<string, string>()
  const held: { ptyId: string; to: string; text?: string }[] = []
  const destroyed: string[] = []
  const closed: string[] = []
  const aborts: { windowKey: string; transferId: string }[] = []
  const moveFailed: { windowKey: string; reason: string }[] = []
  let releaseOverride:
    | ((
        windowKey: string,
        request: { transferId: string; tabIds?: readonly string[] }
      ) => Promise<MainOwnershipReleaseResponse | null>)
    | null = null

  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => live.has(key) && !crashed.has(key),
      isCrashed: (key) => crashed.has(key),
      getRendererId: (key) => rendererIds.get(key) ?? null,
      isReady: (key) => live.has(key) && !crashed.has(key),
      openWindow: (request) => {
        live.add(request.windowKey)
        rendererIds.set(request.windowKey, nextRendererId++)
        return true
      },
      waitUntilReady: async (key) => live.has(key) && !crashed.has(key),
      destroyWindow: (key) => {
        destroyed.push(key)
        live.delete(key)
      },
      closeWindow: (key) => {
        closed.push(key)
        live.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (windowKey, request) => {
        if (releaseOverride) {
          return await releaseOverride(windowKey, request)
        }
        return { transferId: request.transferId, heldInput: {} }
      },
      notifyReleaseAborted: (windowKey, transferId) => {
        aborts.push({ windowKey, transferId })
      },
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: (windowKey, notice) => {
        moveFailed.push({ windowKey, reason: notice.reason })
      },
      getBounds: () => null,
      listRegisteredWindowKeys: () => [...live]
    },
    ptys: {
      movePtyToWindow: (ptyId, to, segments) => {
        holders.set(ptyId, to)
        const text = segments?.map((segment) => segment.data).join('')
        held.push({ ptyId, to, ...(text ? { text } : {}) })
        return true
      },
      bindPtyToWindow: (ptyId, to) => {
        holders.set(ptyId, to)
      },
      clearPtyHolder: (ptyId) => {
        holders.delete(ptyId)
      }
    },
    layout: {
      publishOwnerChange: () => {},
      readWorkspace: (ws) => model.workspaces[ws.slice(ws.indexOf('|') + 1)],
      hasLayoutPartition: () => true,
      applyInCommit: async (_ws, command, commit, visibility) => {
        const applied = applyLayoutCommand(model, command, { ...context, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        if (applied.model !== model && !commit(applied.result, applied.model.workspaces[WS])) {
          return { ok: false, code: 'group_set_changed' }
        }
        model = applied.model
        await save
        return { ok: true, result: applied.result }
      }
    },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput: () => ({ rows: [wt(WS, REPO)] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  }
  const service = new WindowOwnershipService(ports)
  const popOut = async (tabId: string) => {
    const result = await service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId },
      'new-window',
      { cause: 'user' }
    )
    expect(result.ok).toBe(true)
    if (!result.ok) {
      throw new Error(result.code)
    }
    return result.windowKey
  }

  return {
    service,
    a,
    b,
    c,
    live,
    crashed,
    rendererIds,
    holders,
    held,
    destroyed,
    closed,
    aborts,
    moveFailed,
    setReleaseOverride: (fn: typeof releaseOverride) => {
      releaseOverride = fn
    },
    popOut,
    /** Layout writes from here stay on their way to disk until the returned function runs. */
    holdSaves: () => {
      let finish!: () => void
      save = new Promise((resolve) => (finish = resolve))
      return finish
    }
  }
}

describe('tab window transfer failure and crash recovery lifecycle', () => {
  it('keeps a tab window open and reports failure when quiesce times out or draft flush is incomplete (Row 68)', async () => {
    const h = harness()
    h.service.bindPty('pty-b', WS_ID, h.b)
    const tabWindow = await h.popOut(h.b)

    // 1. Draft flush incomplete on tab window close returns false, keeps the tab window and delivers held keys back.
    h.setReleaseOverride(async (_key, req) => ({
      transferId: req.transferId,
      heldInput: { 'pty-b': [{ data: 'draft-keys', inputKind: 'driving' }] },
      flushIncomplete: true
    }))
    const closeIncomplete = await h.service.handleWindowClosing(tabWindow, null)
    expect(closeIncomplete).toBe(false)
    expect(h.closed).toEqual([])
    expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(tabWindow)
    expect(h.holders.get('pty-b')).toBe(tabWindow)
    expect(h.held.at(-1)).toEqual({ ptyId: 'pty-b', to: tabWindow, text: 'draft-keys' })
    expect(h.aborts.at(-1)?.windowKey).toBe(tabWindow)
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: tabWindow,
      reason: 'draft_flush_incomplete'
    })

    // 2. Release timeout on tab window close also returns false and keeps the tab window open.
    h.setReleaseOverride(async () => null)
    const closeTimedOut = await h.service.handleWindowClosing(tabWindow, null)
    expect(closeTimedOut).toBe(false)
    expect(h.closed).toEqual([])
    expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(tabWindow)
    expect(h.moveFailed.at(-1)).toEqual({ windowKey: tabWindow, reason: 'release_timeout' })
  })

  it('aborts tab-window crash recovery if the window recovers while waiting on the workspace transfer lock', async () => {
    const h = harness()
    h.service.bindPty('pty-b', WS_ID, h.b)
    const tabWindow = await h.popOut(h.b)
    const tabRendererId = h.rendererIds.get(tabWindow)!

    // Hold the workspace transfer lock with another tab move on the same workspace.
    let resolveOtherRelease!: (res: MainOwnershipReleaseResponse) => void
    let otherTransferId = ''
    h.setReleaseOverride(
      (_windowKey, request) =>
        new Promise((resolve) => {
          otherTransferId = request.transferId
          resolveOtherRelease = resolve
        })
    )
    const otherMove = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.c },
      'new-window',
      { cause: 'user' }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(otherTransferId).not.toBe('')

    // Tab window crashes while the other move holds the workspace lock; crash recovery waits for unlock.
    h.crashed.add(tabWindow)
    const recovery = h.service.handleWindowRendererGone(tabWindow, tabRendererId)
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Tab window recovers (did-finish-load) before the workspace lock is released.
    h.crashed.delete(tabWindow)

    // Unlock the workspace by finishing the other move.
    resolveOtherRelease({ transferId: otherTransferId, heldInput: {} })
    const otherResult = await otherMove
    expect(otherResult.ok).toBe(true)
    await recovery

    // Recovered tab window must stay open and keep its tab and PTY holder without an un-flushed close.
    expect(h.closed).not.toContain(tabWindow)
    expect(h.destroyed).not.toContain(tabWindow)
    expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(tabWindow)
    expect(h.holders.get('pty-b')).toBe(tabWindow)
  })

  it.each(['workspace', 'workspace batch', 'tab'] as const)(
    'moves a %s out while the save of the tab window just closed is still running',
    async (kind) => {
      const h = harness()
      const tabWindow = await h.popOut(h.b)
      const finishSave = h.holdSaves()
      const closing = h.service.handleWindowClosing(tabWindow, null)
      await vi.waitFor(() => expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(MAIN_WINDOW_KEY))

      const opts = { cause: 'user', sourceWindowKey: MAIN_WINDOW_KEY } as const
      const item = { kind: 'workspace', hostId: HOST, workspaceKey: WS } as const
      const move =
        kind === 'workspace'
          ? h.service.claim(item, 'new-window', opts)
          : kind === 'workspace batch'
            ? h.service.claimBatch([item], 'new-window', opts)
            : h.service.groups.claimTab(
                { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
                'new-window',
                opts
              )
      finishSave()

      expect(await closing).toBe(true)
      const moved = await move
      expect(moved.ok).toBe(true)
      expect(h.service.groups.ownerOfTab(WS_ID, h.b)).toBe(moved.ok && moved.windowKey)
    }
  )

  it('still refuses a second move while the first has not been committed', async () => {
    const h = harness()
    let answer!: (res: MainOwnershipReleaseResponse) => void
    let transferId = ''
    h.setReleaseOverride((_windowKey, request) => {
      transferId = request.transferId
      return new Promise((resolve) => (answer = resolve))
    })
    const first = h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    await vi.waitFor(() => expect(transferId).not.toBe(''))
    const second = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS },
      'new-window',
      { cause: 'user' }
    )
    expect(second).toEqual({ ok: false, code: 'busy' })
    answer({ transferId, heldInput: {} })
    expect((await first).ok).toBe(true)
  })
})

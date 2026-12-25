import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { decodeWindowOwnershipPayload } from '../../../shared/window-ownership/window-claim-codec'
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
import { createWindowSessionFencer } from './window-view-session-fencer'
import { projectWindowSessionForRead } from './window-view-session-read-projection'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

function harness(
  options: {
    refusesWrites?: boolean
    splitLastTab?: boolean
    ownerGroup?: () => string
    shownTab?: () => string
  } = {}
) {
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
  if (options.splitLastTab) {
    const besideGroupId = model.workspaces[WS]!.groups[0]!.id
    model = build(
      context,
      [{ type: 'splitGroup', workspace: WS, tabId: c, besideGroupId, direction: 'right' }],
      model
    ).model
  }
  const payloads = new Map<string, unknown>()
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const crashed = new Set<string>()
  const rendererIds = new Map<string, number>([[MAIN_WINDOW_KEY, 1]])
  let nextRendererId = 2
  const holders = new Map<string, string>()
  const held: { ptyId: string; to: string; text?: string }[] = []
  const destroyed: string[] = []
  const closed: string[] = []
  const fronted: { windowKey: string; tabId?: string; leafId?: string }[] = []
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
      selectWorkspace: (windowKey, _ref, selected) => {
        fronted.push({ windowKey, ...selected })
      },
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
      ...(options.ownerGroup ? { activeGroupOfOwner: options.ownerGroup } : {}),
      ...(options.shownTab ? { activeTabOfGroup: options.shownTab } : {}),
      activePaneOfTab: (_ws, entityId) => `caret of ${entityId}`,
      readWorkspace: (ws) => model.workspaces[ws.slice(ws.indexOf('|') + 1)],
      hasLayoutPartition: () => true,
      applyInCommit: async (_ws, command, commit, visibility) => {
        if (options.refusesWrites) {
          return { ok: false, code: 'group_set_changed' }
        }
        const applied = applyLayoutCommand(model, command, { ...context, visibility })
        if (!applied.ok) {
          return { ok: false, code: applied.code }
        }
        if (applied.model !== model && !commit(applied.result, applied.model.workspaces[WS])) {
          return { ok: false, code: 'group_set_changed' }
        }
        model = applied.model
        return { ok: true, result: applied.result }
      }
    },
    persistence: {
      setWindowPayload: (key, payload) => void payloads.set(key, payload),
      clearWindowPayload: () => {}
    },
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
    payloads,
    fronted,
    layout: () => model.workspaces[WS]!,
    /** A plain layout write from outside the service. */
    write: (command: Parameters<typeof build>[1][number]) => {
      model = build(context, [command], model).model
    },
    groupOf: (tabId: string) =>
      model.workspaces[WS]!.groups.find((group) => group.tabOrder.includes(tabId))!.id
  }
}

describe('tab window transfer failure and crash recovery lifecycle', () => {
  it('tells the window of a tab that its host refused the move', async () => {
    const h = harness({ refusesWrites: true })
    const moved = await h.service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: h.b },
      'new-window',
      { cause: 'user' }
    )
    expect(moved).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.moveFailed).toEqual([{ windowKey: 'main', reason: 'layout_write_refused' }])
  })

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

  it('restores the split a tab window last had in front, and the workspace owner keeps its own', async () => {
    const h = harness({ splitLastTab: true })
    const tabWindow = await h.popOut(h.b)
    await h.service.groups.claimGroup(
      { kind: 'group', hostId: HOST, workspaceKey: WS, groupId: h.groupOf(h.c) },
      { windowKey: tabWindow },
      { cause: 'user' }
    )
    const mainSplit = h.groupOf(h.a)
    const left = h.groupOf(h.b)
    const right = h.groupOf(h.c)
    expect(new Set([mainSplit, left, right]).size).toBe(3)
    const stored = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: WS,
      activeGroupIdByWorktree: { [WS]: mainSplit }
    }
    const fencer = createWindowSessionFencer(h.service)
    const restoredSplit = (windowKey: string) =>
      projectWindowSessionForRead(
        stored,
        null,
        windowKey,
        h.service.ownerOf,
        true,
        decodeWindowOwnershipPayload(h.payloads.get(tabWindow))!.view,
        h.service.shareOf
      ).activeGroupIdByWorktree?.[WS]

    // While running, a window sends changed keys; at quit it sends the whole session.
    const patched = fencer.fenceEntriesPatch(
      stored,
      { fields: {}, entries: { activeGroupIdByWorktree: { set: { [WS]: right }, remove: [] } } },
      null,
      tabWindow
    )
    expect(patched.entries.activeGroupIdByWorktree).toBeUndefined()
    expect(restoredSplit(tabWindow)).toBe(right)

    const whole = { ...stored, activeGroupIdByWorktree: { [WS]: left } }
    const saved = fencer.fenceState(stored, whole, null, tabWindow)
    expect(saved.activeGroupIdByWorktree).toEqual({ [WS]: mainSplit })
    expect(restoredSplit(tabWindow)).toBe(left)

    // A split another window holds is never taken.
    fencer.fencePatch(stored, { activeGroupIdByWorktree: { [WS]: mainSplit } }, null, tabWindow)
    expect(restoredSplit(tabWindow)).toBe(left)
    expect(restoredSplit(MAIN_WINDOW_KEY)).toBe(mainSplit)

    // Nor handed back to the owner while the desktop record still names one that moved out.
    stored.activeGroupIdByWorktree = { [WS]: left }
    expect(restoredSplit(MAIN_WINDOW_KEY)).toBeUndefined()
  })
})

describe('where a moved tab lands', () => {
  const strips = (h: ReturnType<typeof harness>) => h.layout().groups.map((group) => group.tabOrder)
  it('the last tab of a strip joins the strip of the window it moves to, in front there', async () => {
    const h = harness({ splitLastTab: true })
    const tabWindow = await h.popOut(h.a)

    await h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.c], target: { windowKey: tabWindow } },
      { cause: 'user' }
    )
    expect(strips(h)).toEqual([[h.b], [h.a, h.c]])
    expect(h.fronted.at(-1)).toEqual({
      windowKey: tabWindow,
      tabId: h.c,
      leafId: `caret of ${h.layout().tabs.find(({ id }) => id === h.c)!.entityId}`
    })

    await h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.c], target: { windowKey: MAIN_WINDOW_KEY } },
      { cause: 'user' }
    )
    expect(strips(h)).toEqual([[h.c, h.b], [h.a]])
    expect(h.fronted.at(-1)).toMatchObject({ windowKey: MAIN_WINDOW_KEY, tabId: h.c })
  })

  it('a tab whose strip is gone comes back into the strip main has now, not as a split', async () => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)
    // Main splits C off, then closes the strip B came from.
    h.write({
      type: 'splitGroup',
      workspace: WS,
      tabId: h.c,
      besideGroupId: h.groupOf(h.a),
      direction: 'right'
    })
    h.write({ type: 'closeTabs', workspace: WS, tabIds: [h.a] })
    await h.service.release(tabWindow)
    expect(strips(h)).toEqual([[h.b, h.c]])
  })

  it.each(['Move back', 'its strip menu'])(
    'a strip moved as a whole comes back as the split it was, in front, by %s',
    async (how) => {
      const h = harness({ splitLastTab: true, shownTab: () => h.b })
      const strip = h.groupOf(h.a)
      const before = structuredClone(h.layout())
      const item = { kind: 'group', hostId: HOST, workspaceKey: WS, groupId: strip } as const
      const moved = await h.service.groups.claimGroup(item, 'new-window', { cause: 'user' })
      if (!moved.ok) {
        throw new Error(moved.code)
      }
      await (how === 'Move back'
        ? h.service.release(moved.windowKey)
        : h.service.groups.claimGroup(item, { windowKey: MAIN_WINDOW_KEY }, { cause: 'user' }))
      expect(h.layout().groups).toEqual(before.groups)
      expect(h.layout().groupLayout).toEqual(before.groupLayout)
      expect(h.fronted.map(({ windowKey, tabId }) => [windowKey, tabId])).toEqual([
        [moved.windowKey, h.b],
        [MAIN_WINDOW_KEY, h.b]
      ])
    }
  )

  const orders = <T>(items: readonly T[]): T[][] =>
    items.length < 2
      ? [[...items]]
      : items.flatMap((item) =>
          orders(items.filter((other) => other !== item)).map((rest) => [item, ...rest])
        )
  const moveStripOut = async (h: ReturnType<typeof harness>, groupId: string) => {
    const moved = await h.service.groups.claimGroup(
      { kind: 'group', hostId: HOST, workspaceKey: WS, groupId },
      'new-window',
      { cause: 'user' }
    )
    if (!moved.ok) {
      throw new Error(moved.code)
    }
    return moved.windowKey
  }

  it.each([2, 3])(
    '%i strips come back as the splits they were, whatever order they left and return in',
    async (count) => {
      const indexes = Array.from({ length: count }, (_, index) => index)
      for (const leaving of orders(indexes)) {
        for (const returning of orders(indexes)) {
          const h = harness({ splitLastTab: true })
          if (count === 3) {
            h.write({
              type: 'splitGroup',
              workspace: WS,
              tabId: h.b,
              besideGroupId: h.groupOf(h.a),
              direction: 'right'
            })
          }
          const before = structuredClone(h.layout())
          const windows = new Map<number, string>()
          for (const index of leaving) {
            windows.set(index, await moveStripOut(h, before.groups[index]!.id))
          }
          for (const index of returning) {
            await h.service.release(windows.get(index)!)
          }
          const order = `left ${leaving.join()}, returned ${returning.join()}`
          expect(h.layout().groups, order).toEqual(before.groups)
          expect(h.layout().groupLayout, order).toEqual(before.groupLayout)
        }
      }
    }
  )

  it('a strip keeps its split when it goes from one window to another', async () => {
    const h = harness({ splitLastTab: true })
    const before = structuredClone(h.layout())
    const strip = h.groupOf(h.c)
    await moveStripOut(h, strip)
    await h.service.release(await moveStripOut(h, strip))
    expect(h.layout().groupLayout).toEqual(before.groupLayout)
  })

  it('a strip that only carries a tab joins the tab bar and makes no split of the strip beside it', async () => {
    const h = harness()
    const carried = await h.popOut(h.b)
    // What is left was the only strip, so it is no split of its own either.
    const rest = await moveStripOut(h, h.groupOf(h.a))
    await h.service.release(carried)
    await h.service.release(rest)
    expect(strips(h)).toHaveLength(1)
  })

  it('a tab whose strip is gone joins the split the workspace’s owner shows', async () => {
    let shown = ''
    const h = harness({ ownerGroup: () => shown })
    const tabWindow = await h.popOut(h.b)
    const splitOff = (tabId: string, besideGroupId: string) =>
      h.write({ type: 'splitGroup', workspace: WS, tabId, besideGroupId, direction: 'right' })
    splitOff(h.c, h.groupOf(h.a))
    h.write({ type: 'createTerminalTab', workspace: WS, groupId: h.groupOf(h.c) })
    const last = h.layout().tabs.at(-1)!.id
    splitOff(last, h.groupOf(h.c))
    h.write({ type: 'closeTabs', workspace: WS, tabIds: [h.a] })
    shown = h.groupOf(last)
    await h.service.release(tabWindow)
    expect(strips(h)).toEqual([[h.c], [last, h.b]])
  })

  it.each([
    { cause: 'agent', select: undefined, shown: 0 },
    { cause: 'agent', select: true, shown: 1 },
    { cause: 'user', select: undefined, shown: 1 }
  ] as const)('moving a tab window back by $cause, select $select, shows $shown', async (move) => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)
    h.fronted.length = 0
    await h.service.release(tabWindow, undefined, { cause: move.cause, select: move.select })
    expect(h.fronted).toHaveLength(move.shown)
  })

  it('neither an agent’s move nor closing a tab window changes the tab in front', async () => {
    const h = harness()
    const tabWindow = await h.popOut(h.b)
    h.fronted.length = 0
    await h.service.groups.moveTabs(
      { hostId: HOST, workspaceKey: WS, tabIds: [h.c], target: { windowKey: tabWindow } },
      { cause: 'agent' }
    )
    await h.service.handleWindowClosing(tabWindow, null)
    expect(h.fronted).toEqual([])
  })
})

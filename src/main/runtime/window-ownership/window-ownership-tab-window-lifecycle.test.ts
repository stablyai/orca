import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim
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
import type { OwnershipMoveFailedRetry } from '../../../shared/window-ownership/window-ownership-contracts'
import { WindowOwnershipService } from './window-ownership'
import type { MainOwnershipReleaseResponse, WindowOwnershipPorts } from './window-ownership-ports'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!
const WS_B = `${REPO}::/work/b`
const WS_C = `${REPO}::/work/c`
const WS_CHILD = `${REPO}::/work/child`
const WS_B_ID = workspaceIdentityOf(HOST, WS_B)
const WS_C_ID = workspaceIdentityOf(HOST, WS_C)
const WS_CHILD_ID = workspaceIdentityOf(HOST, WS_CHILD)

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
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const crashed = new Set<string>()
  const rendererIds = new Map<string, number>([[MAIN_WINDOW_KEY, 1]])
  let nextRendererId = 2
  const holders = new Map<string, string>()
  const held: { ptyId: string; to: string; text?: string }[] = []
  const destroyed: string[] = []
  const closed: string[] = []
  const aborts: { windowKey: string; transferId: string }[] = []
  const moveFailed: {
    windowKey: string
    reason: string
    retry?: OwnershipMoveFailedRetry
  }[] = []
  let archivedWorkspaces = new Set<string>()
  let releaseOverride:
    | ((
        windowKey: string,
        request: { transferId: string; tabIds?: readonly string[] }
      ) => Promise<MainOwnershipReleaseResponse | null>)
    | null = null
  let protectedPagesOverride: ((windowKey: string) => Promise<boolean>) | null = null
  let syncProtectedPagesOverride: ((windowKey: string) => boolean) | null = null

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
        moveFailed.push({
          windowKey,
          reason: notice.reason,
          ...(notice.retry ? { retry: notice.retry } : {})
        })
      },
      getBounds: () => null,
      hasProtectedClientPages: async (windowKey) =>
        protectedPagesOverride ? await protectedPagesOverride(windowKey) : false,
      hasSyncProtectedClientPages: (windowKey) =>
        syncProtectedPagesOverride ? syncProtectedPagesOverride(windowKey) : false,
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
        return { ok: true, result: applied.result }
      }
    },
    persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
    catalog: {
      getMembershipInput: () => ({
        rows: [
          ...[WS, WS_B, WS_C].map((id) => wt(id, REPO, { isArchived: archivedWorkspaces.has(id) })),
          {
            ...wt(WS_CHILD, REPO, { isArchived: archivedWorkspaces.has(WS_CHILD) }),
            lineage: { parentWorktreeId: WS }
          }
        ]
      }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: (_hostId, key) => ({
        exists: true,
        isArchived: archivedWorkspaces.has(key)
      }),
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
    setProtectedPagesOverride: (fn: typeof protectedPagesOverride) => {
      protectedPagesOverride = fn
    },
    setSyncProtectedPagesOverride: (fn: typeof syncProtectedPagesOverride) => {
      syncProtectedPagesOverride = fn
    },
    setArchived: (key: string, archived: boolean) => {
      if (archived) {
        archivedWorkspaces.add(key)
      } else {
        archivedWorkspaces.delete(key)
      }
    },
    openBrowserTab: () => {
      const opened = applyLayoutCommand(
        model,
        { type: 'openBrowserTab', workspace: WS, pageId: 'page-client-1' },
        context
      )
      if (!opened.ok || !opened.result?.tabId) {
        throw new Error('expected browser tab')
      }
      model = opened.model
      return { tabId: opened.result.tabId, pageId: 'page-client-1' }
    },
    popOut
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

  it('protects closing pop-out and workspace windows with unsaved client-hosted pages (including late edits) and allows Move anyway', async () => {
    const h = harness()
    const { tabId: browserTabId } = h.openBrowserTab()
    const popout = await h.popOut(browserTabId)
    const checked: string[] = []
    h.setProtectedPagesOverride(async (windowKey) => {
      checked.push(windowKey)
      return true
    })

    // 1. Moving the last tab back refuses to destroy the pop-out window while protected.
    const movedBack = await h.service.groups.moveTabs(
      {
        hostId: HOST,
        workspaceKey: WS,
        tabIds: [browserTabId],
        target: { windowKey: MAIN_WINDOW_KEY }
      },
      { cause: 'user' }
    )
    expect(movedBack).toEqual({ ok: false, code: 'commit_failed' })
    expect(checked).toEqual([popout])
    expect(h.closed).toEqual([])
    expect(h.service.groups.ownerOfTab(WS_ID, browserTabId)).toBe(popout)
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: popout,
      reason: 'unsaved_browser_page',
      retry: {
        kind: 'moveTabs',
        workspace: WS_ID,
        tabIds: [browserTabId],
        target: { windowKey: MAIN_WINDOW_KEY }
      }
    })

    // 2. Clicking X on the pop-out window also refuses while protected.
    expect(await h.service.handleWindowClosing(popout, null)).toBe(false)
    expect(h.closed).toEqual([])
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: popout,
      reason: 'unsaved_browser_page',
      retry: { kind: 'release', windowKey: popout }
    })

    // 3. Edit typed during requestRelease (TOCTOU) is caught by the synchronous re-check before commit.
    let becameDirtyDuringRelease = false
    h.setProtectedPagesOverride(async () => false)
    h.setSyncProtectedPagesOverride((key) => key === popout && becameDirtyDuringRelease)
    h.setReleaseOverride(async (_windowKey, request) => {
      becameDirtyDuringRelease = true
      return { transferId: request.transferId, heldInput: {} }
    })
    expect(await h.service.handleWindowClosing(popout, null)).toBe(false)
    expect(h.closed).toEqual([])
    expect(h.service.groups.ownerOfTab(WS_ID, browserTabId)).toBe(popout)
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: popout,
      reason: 'unsaved_browser_page',
      retry: { kind: 'release', windowKey: popout }
    })

    // 4. Explicit discardUnsavedBrowserPages ("Move anyway") moves back and closes the pop-out cleanly.
    h.setReleaseOverride(null)
    // A beforeunload-only draft created during requestRelease (without sync edit latch) is caught by post-release async re-probe.
    let jsOnlyDraftAfterRelease = false
    h.setSyncProtectedPagesOverride(null)
    h.setProtectedPagesOverride(async (key) => key === popout && jsOnlyDraftAfterRelease)
    h.setReleaseOverride(async (_windowKey, request) => {
      jsOnlyDraftAfterRelease = true
      return { transferId: request.transferId, heldInput: {} }
    })
    expect(await h.service.release(popout)).toBe(false)
    expect(h.closed).toEqual([])
    h.setReleaseOverride(null)
    expect(await h.service.release(popout, undefined, { discardUnsavedBrowserPages: true })).toBe(
      true
    )
    expect(h.closed).toEqual([popout])
    expect(h.service.groups.ownerOfTab(WS_ID, browserTabId)).toBe(MAIN_WINDOW_KEY)

    // 5. Closing or releasing a workspace window with unsaved client-hosted pages is also protected and overridable.
    const wsClaim = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS },
      'new-window',
      { cause: 'user' }
    )
    expect(wsClaim.ok).toBe(true)
    if (!wsClaim.ok) {
      throw new Error(wsClaim.code)
    }
    const wsWindow = wsClaim.windowKey
    h.setProtectedPagesOverride(async (key) => key === wsWindow)
    h.setSyncProtectedPagesOverride(null)
    expect(await h.service.handleWindowClosing(wsWindow, null)).toBe(false)
    expect(h.service.ownerOf(WS_ID)).toBe(wsWindow)
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: wsWindow,
      reason: 'unsaved_browser_page',
      retry: { kind: 'release', windowKey: wsWindow }
    })

    // Late edit during workspace-window requestRelease is also caught before commit.
    let wsDirtyDuringRelease = false
    h.setProtectedPagesOverride(async () => false)
    h.setSyncProtectedPagesOverride((key) => key === wsWindow && wsDirtyDuringRelease)
    h.setReleaseOverride(async (_windowKey, request) => {
      wsDirtyDuringRelease = true
      return { transferId: request.transferId, heldInput: {} }
    })
    expect(await h.service.handleWindowClosing(wsWindow, null)).toBe(false)
    expect(h.service.ownerOf(WS_ID)).toBe(wsWindow)
    expect(h.moveFailed.at(-1)).toEqual({
      windowKey: wsWindow,
      reason: 'unsaved_browser_page',
      retry: { kind: 'release', windowKey: wsWindow }
    })

    // "Move anyway" releases the workspace window back to main and closes it.
    h.setReleaseOverride(null)
    await h.service.release(wsWindow, undefined, { discardUnsavedBrowserPages: true })
    expect(h.closed).toContain(wsWindow)
    expect(h.service.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
  })

  it('isolates bystander windows on multi-window release, preserves claim target on retry, and lets archived reparent close', async () => {
    const h = harness()
    const claimA: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS }
    const claimB: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_B }
    const claimC: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_C }
    const soloRes = await h.service.claim(claimA, 'new-window', { cause: 'user' })
    const pairRes = await h.service.claimBatch([claimB, claimC], 'new-window', { cause: 'user' })
    if (!soloRes.ok || !pairRes.ok) {
      throw new Error('expected solo and pair windows')
    }
    const solo = soloRes.windowKey
    const pair = pairRes.windowKey

    // 1. Multi-window batch release: only SOLO gets unsaved_browser_page + retry; PAIR gets bystander notice with no retry.
    h.setProtectedPagesOverride(async (key) => key === solo)
    h.moveFailed.length = 0
    await h.service.releaseItems([claimA, claimB])
    expect(h.moveFailed).toEqual(
      expect.arrayContaining([
        {
          windowKey: solo,
          reason: 'unsaved_browser_page',
          retry: { kind: 'releaseItems', items: [claimA, claimB] }
        },
        { windowKey: pair, reason: 'other_window_unsaved_browser_page' }
      ])
    )
    expect(h.moveFailed.find((n) => n.windowKey === pair)?.retry).toBeUndefined()

    // Retrying with the exact items closes SOLO and releases A+B, leaving PAIR open with C untouched.
    await h.service.releaseItems([claimA, claimB], { discardUnsavedBrowserPages: true })
    expect(h.closed).toContain(solo)
    expect(h.closed).not.toContain(pair)
    expect(h.service.ownerOf(WS_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(WS_B_ID)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(WS_C_ID)).toBe(pair)

    // 2. Claiming A out of a closing window into PAIR preserves PAIR as the retry destination.
    const solo2Res = await h.service.claim(claimA, 'new-window', { cause: 'user' })
    if (!solo2Res.ok) {
      throw new Error(solo2Res.code)
    }
    const solo2 = solo2Res.windowKey
    h.setProtectedPagesOverride(async (key) => key === solo2)
    h.moveFailed.length = 0
    const blockedClaim = await h.service.claim(claimA, { windowKey: pair }, { cause: 'user' })
    expect(blockedClaim).toEqual({ ok: false, code: 'commit_failed' })
    expect(h.moveFailed).toEqual([
      {
        windowKey: solo2,
        reason: 'unsaved_browser_page',
        retry: { kind: 'claim', items: [claimA], target: { windowKey: pair } }
      }
    ])
    const forcedClaim = await h.service.claim(
      claimA,
      { windowKey: pair },
      { cause: 'user', discardUnsavedBrowserPages: true }
    )
    expect(forcedClaim).toEqual({ ok: true, windowKey: pair })
    expect(h.closed).toContain(solo2)
    expect(h.service.ownerOf(WS_ID)).toBe(pair)

    // 3. Archiving a workspace triggers a reparent reconcile that must close the window without probing.
    const solo3Res = await h.service.claim(claimB, 'new-window', { cause: 'user' })
    if (!solo3Res.ok) {
      throw new Error(solo3Res.code)
    }
    const solo3 = solo3Res.windowKey
    let probedOnArchive = false
    h.setProtectedPagesOverride(async () => {
      probedOnArchive = true
      return true
    })
    h.moveFailed.length = 0
    h.setArchived(WS_B, true)
    await h.service.reconcileMembershipNow()
    expect(probedOnArchive).toBe(false)
    expect(h.moveFailed).toEqual([])
    expect(h.closed).toContain(solo3)

    // 4. Parent + child batch claim keeps evicted child in retry payload so Move anyway closes child's window.
    const claimChild: WindowClaim = { kind: 'workspace', hostId: HOST, workspaceKey: WS_CHILD }
    const childWinRes = await h.service.claim(claimChild, 'new-window', { cause: 'user' })
    if (!childWinRes.ok) {
      throw new Error(childWinRes.code)
    }
    const childWin = childWinRes.windowKey
    h.setProtectedPagesOverride(async (key) => key === childWin)
    h.moveFailed.length = 0
    const blockedBatch = await h.service.claimBatch([claimA, claimChild], 'new-window', {
      cause: 'user'
    })
    expect(blockedBatch).toEqual({ ok: false, code: 'commit_failed' })
    const childNotice = h.moveFailed.find((n) => n.windowKey === childWin)
    expect(childNotice).toEqual({
      windowKey: childWin,
      reason: 'unsaved_browser_page',
      retry: { kind: 'claim', items: [claimA, claimChild], target: 'new-window' }
    })
    const forcedBatch = await h.service.claimBatch([claimA, claimChild], 'new-window', {
      cause: 'user',
      discardUnsavedBrowserPages: true
    })
    expect(forcedBatch.ok).toBe(true)
    if (!forcedBatch.ok) {
      throw new Error(forcedBatch.code)
    }
    expect(h.closed).toContain(childWin)
    expect(h.service.ownerOf(WS_ID)).toBe(forcedBatch.windowKey)
    expect(h.service.ownerOf(WS_CHILD_ID)).toBe(forcedBatch.windowKey)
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
})

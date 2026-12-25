import { describe, expect, it } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import type { FolderLineageRecordOf } from '../../../shared/worktree/lineage/folder-lineage-parents'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import { lineageEdge } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  BOT_1_HOME,
  BOT_2_HOME,
  OWNERSHIP_TEST_HOST as HOST,
  REPO_A,
  REPO_B,
  WS_1,
  WS_2,
  WS_3,
  botClaim,
  createWindowOwnershipTestHarness,
  makeOwnershipRow as makeRow,
  wsClaim
} from './window-ownership-service.test-fixture'

function createHarness(options?: {
  rows?: Worktree[]
  lineageById?: Record<string, WorktreeLineage>
  folderRecordOf?: FolderLineageRecordOf<Worktree>
  bots?: readonly { botId: string; homeKey: string }[]
}) {
  return createWindowOwnershipTestHarness({
    rows: options?.rows ?? [
      makeRow(WS_1, REPO_A),
      makeRow(WS_2, REPO_A),
      makeRow(WS_3, REPO_B),
      makeRow(BOT_1_HOME, 'folder-group:bots'),
      makeRow(BOT_2_HOME, 'folder-group:bots')
    ],
    lineageById: options?.lineageById,
    folderRecordOf: options?.folderRecordOf,
    bots: options?.bots
  })
}

describe('commit validation, closing-receiver rejection, and receiver selection', () => {
  it('rejects a live-but-closing receiver before mutating claims, owners, persistence, or PTYs (including mid-quiesce)', async () => {
    const h = createHarness()
    const ws1Id = workspaceIdentityOf(HOST, WS_1)
    const ws2Id = workspaceIdentityOf(HOST, WS_2)
    h.service.bindPty('pty-1', ws1Id)

    const receiver = await h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    expect(receiver.ok).toBe(true)
    if (!receiver.ok) {
      return
    }
    const receiverKey = receiver.windowKey
    const claimsBefore = h.service.claimsSnapshot().claims
    const persistedBefore = structuredClone(h.persisted.get(receiverKey))

    // Start closing the receiver while Main is quiescing for WS_1: receiver stays live, but enters closingWindows.
    let releaseCloseQuiesce!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseCloseQuiesce = resolve
    })
    let closingPromise: Promise<boolean> | null = null
    h.setOnRequestRelease(async (windowKey) => {
      if (windowKey === MAIN_WINDOW_KEY && !closingPromise) {
        // Mark receiver as closing (live=true, closingWindows has receiverKey) before claim commits.
        closingPromise = h.service.handleWindowClosing(receiverKey, null)
        expect(h.service.isWindowClosing(receiverKey)).toBe(true)
        expect(h.liveWindows.has(receiverKey)).toBe(true)
        return
      }
      if (windowKey === receiverKey) {
        await closeGate
      }
    })

    const claimResult = await h.service.claim(
      wsClaim(WS_1),
      { windowKey: receiverKey },
      { cause: 'user', sourceWindowKey: MAIN_WINDOW_KEY }
    )
    expect(claimResult).toEqual({ ok: false, code: 'target_failed' })
    // Zero mutation before close finishes: WS_1 stays on Main, PTY stays on Main, receiver claims untouched.
    expect(h.service.ownerOf(ws1Id)).toBe(MAIN_WINDOW_KEY)
    expect(h.service.ownerOf(ws2Id)).toBe(receiverKey)
    expect(h.ptyHolders.get('pty-1')).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual(claimsBefore)
    expect(h.persisted.get(receiverKey)).toEqual(persistedBefore)

    // Pre-flight also refuses immediately while receiver is closing.
    const preflightRefused = await h.service.claim(
      wsClaim(WS_3),
      { windowKey: receiverKey },
      { cause: 'user' }
    )
    expect(preflightRefused).toEqual({ ok: false, code: 'invalid_target' })

    releaseCloseQuiesce()
    await closingPromise
  })

  it('rejects the entire batch when any selected item is invalid or becomes invalid mid-quiesce', async () => {
    const h = createHarness()
    h.rows[1] = { ...h.rows[1], isArchived: true }

    const initialRefused = await h.service.claimBatch(
      [wsClaim(WS_1), wsClaim(WS_2)],
      'new-window',
      { cause: 'user' }
    )
    expect(initialRefused).toEqual({ ok: false, code: 'workspace_archived' })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual([])

    // Now valid initially, then WS_2 gets archived while Main quiesces -> whole batch refused at commit.
    h.rows[1] = { ...h.rows[1], isArchived: false }
    h.setOnRequestRelease((windowKey) => {
      if (windowKey === MAIN_WINDOW_KEY) {
        h.rows[1] = { ...h.rows[1], isArchived: true }
      }
    })
    const commitRefused = await h.service.claimBatch([wsClaim(WS_1), wsClaim(WS_2)], 'new-window', {
      cause: 'user'
    })
    expect(commitRefused).toEqual({ ok: false, code: 'workspace_archived' })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
    expect(h.service.claimsSnapshot().claims).toEqual([])
  })

  it('refuses a targeted release when a nested bot would land in its enclosing bot window instead of Main', async () => {
    let nested = false
    const h = createHarness({
      folderRecordOf: (row) =>
        nested && row.id === BOT_2_HOME ? { parentWorkspaceKey: BOT_1_HOME } : null
    })
    const outerClaim = botClaim('bot-1', BOT_1_HOME)
    const innerClaim = botClaim('bot-2', BOT_2_HOME)

    const outer = await h.service.claim(outerClaim, 'new-window', { cause: 'user' })
    const inner = await h.service.claim(innerClaim, 'new-window', { cause: 'user' })
    expect(outer.ok && inner.ok).toBe(true)
    if (!outer.ok || !inner.ok) {
      return
    }

    // Nest bot-2 under bot-1 after snapshot was read -> targeted release to Main refuses without mutating.
    nested = true
    await expect(
      h.service.release(inner.windowKey, innerClaim, { targetWindowKey: MAIN_WINDOW_KEY })
    ).resolves.toEqual({ ok: false, code: 'target_failed' })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(inner.windowKey)

    // Un-nest -> targeted release to Main succeeds, selects bot-2 in Main, and focuses Main.
    nested = false
    h.selected.length = 0
    h.focused.length = 0
    await expect(
      h.service.release(inner.windowKey, innerClaim, { targetWindowKey: MAIN_WINDOW_KEY })
    ).resolves.toEqual({ ok: true, windowKey: MAIN_WINDOW_KEY })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(MAIN_WINDOW_KEY)
    expect(h.selected).toEqual([
      {
        windowKey: MAIN_WINDOW_KEY,
        ref: { hostId: HOST, workspaceKey: BOT_2_HOME },
        providesInitialSurface: true
      }
    ])
    expect(h.focused).toContainEqual({ windowKey: MAIN_WINDOW_KEY, mode: 'focus' })
  })

  it('rejects a targeted workspace release when the enclosing parent window is closing', async () => {
    const wsChild = `${REPO_A}::/work/child`
    const rows = [makeRow(WS_1, REPO_A), makeRow(wsChild, REPO_A)]
    const h = createHarness({
      rows,
      lineageById: { [wsChild]: lineageEdge(rows[1], rows[0]) }
    })

    const parentWin = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const childWin = await h.service.claim(wsClaim(wsChild), 'new-window', { cause: 'user' })
    expect(parentWin.ok && childWin.ok).toBe(true)
    if (!parentWin.ok || !childWin.ok) {
      return
    }

    // Targeted release to Main is refused because child lands in parentWin, not Main.
    await expect(
      h.service.release(childWin.windowKey, wsClaim(wsChild), {
        targetWindowKey: MAIN_WINDOW_KEY
      })
    ).resolves.toEqual({ ok: false, code: 'target_failed' })

    // Mark parentWin as closing mid-quiesce -> targeted release to parentWin is refused before mutation.
    let releaseParentClose!: () => void
    const parentCloseGate = new Promise<void>((resolve) => {
      releaseParentClose = resolve
    })
    let parentClosing: Promise<boolean> | null = null
    h.setOnRequestRelease(async (windowKey) => {
      if (windowKey === childWin.windowKey && !parentClosing) {
        parentClosing = h.service.handleWindowClosing(parentWin.windowKey, null)
        return
      }
      if (windowKey === parentWin.windowKey) {
        await parentCloseGate
      }
    })

    await expect(
      h.service.release(childWin.windowKey, wsClaim(wsChild), {
        targetWindowKey: parentWin.windowKey
      })
    ).resolves.toEqual({ ok: false, code: 'target_failed' })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, wsChild))).toBe(childWin.windowKey)

    releaseParentClose()
    await parentClosing
  })

  it('selects and focuses the receiver when claiming a bot or workspace into an existing window, and excludes floating terminal from tear-off eligibility', async () => {
    const h = createHarness()
    const b1 = botClaim('bot-1', BOT_1_HOME)
    const b2 = botClaim('bot-2', BOT_2_HOME)
    const floating: WindowClaim = {
      kind: 'workspace',
      hostId: HOST,
      workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
    }

    // Claim bot-1 into a new bot window: receiver gets selectWorkspace with providesInitialSurface (move-in signal).
    h.selected.length = 0
    const botWin = await h.service.claim(b1, 'new-window', { cause: 'user' })
    expect(botWin.ok).toBe(true)
    if (!botWin.ok) {
      return
    }
    expect(h.selected).toEqual([
      {
        windowKey: botWin.windowKey,
        ref: { hostId: HOST, workspaceKey: BOT_1_HOME },
        providesInitialSurface: true
      }
    ])
    // Attach floating terminal to the 1-bot window: tear-off eligibility must still be false.
    const attachFloating = await h.service.claim(
      floating,
      { windowKey: botWin.windowKey },
      { cause: 'user', select: false }
    )
    expect(attachFloating.ok).toBe(true)
    expect(h.service.listMoveDestinations(b1).canOpenInNewWindow).toBe(false)

    // Claim bot-2 into the existing bot window: receiver selects bot-2 with providesInitialSurface and focuses.
    h.selected.length = 0
    h.focused.length = 0
    const movedBot = await h.service.claim(
      b2,
      { windowKey: botWin.windowKey },
      { cause: 'user', select: true, sourceWindowKey: MAIN_WINDOW_KEY }
    )
    expect(movedBot).toEqual({ ok: true, windowKey: botWin.windowKey })
    expect(h.selected).toEqual([
      {
        windowKey: botWin.windowKey,
        ref: { hostId: HOST, workspaceKey: BOT_2_HOME },
        providesInitialSurface: true
      }
    ])
    expect(h.focused).toContainEqual({ windowKey: botWin.windowKey, mode: 'focus' })
    // With 2 bots (+ floating), bot-1 can now tear off into a new window.
    expect(h.service.listMoveDestinations(b1).canOpenInNewWindow).toBe(true)

    // Claim WS_2 into an existing workspace window holding WS_1: receiver selects WS_2 and focuses.
    const wsWin = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(wsWin.ok).toBe(true)
    if (!wsWin.ok) {
      return
    }
    h.selected.length = 0
    h.focused.length = 0
    const movedWs = await h.service.claim(
      wsClaim(WS_2),
      { windowKey: wsWin.windowKey },
      { cause: 'user', select: true, sourceWindowKey: MAIN_WINDOW_KEY }
    )
    expect(movedWs).toEqual({ ok: true, windowKey: wsWin.windowKey })
    expect(h.selected).toEqual([
      {
        windowKey: wsWin.windowKey,
        ref: { hostId: HOST, workspaceKey: WS_2 }
      }
    ])
    expect(h.focused).toContainEqual({ windowKey: wsWin.windowKey, mode: 'focus' })
  })

  it('rejects a workspace claim whose instanceId went stale mid-quiesce and enforces sourceWindowKey on untargeted batch releases', async () => {
    const rows = [makeRow(WS_1, REPO_A), makeRow(WS_2, REPO_A)]
    const h = createHarness({ rows })

    const winA = await h.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    const winB = await h.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    expect(winA.ok && winB.ok).toBe(true)
    if (!winA.ok || !winB.ok) {
      return
    }

    // Untargeted batch release with sourceWindowKey must refuse if an item is owned by another window.
    await expect(
      h.service.releaseItems([wsClaim(WS_2)], { sourceWindowKey: winA.windowKey })
    ).resolves.toEqual({ ok: false, code: 'invalid_target' })
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(winB.windowKey)

    // Recreating WS_1 with a new instanceId while transfer quiesces must fail commit validation.
    h.setOnRequestRelease(() => {
      rows[0] = makeRow(WS_1, REPO_A, { instanceId: 'inst-recreated' })
    })
    const moveResult = await h.service.claim(
      wsClaim(WS_1),
      { windowKey: winB.windowKey },
      { cause: 'user' }
    )
    expect(moveResult).toEqual({ ok: false, code: 'item_not_found' })
    expect(
      h.service.claimsSnapshot().claims.find((entry) => entry.windowKey === winB.windowKey)?.claims
    ).toHaveLength(1)
  })
})

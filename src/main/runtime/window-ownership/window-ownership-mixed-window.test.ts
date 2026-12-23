import { describe, expect, it, vi } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  decodeWindowOwnershipPayload,
  workspaceIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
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

const BOT_1_WORKER = `${REPO_A}::/work/bot1-worker`

function makeMixedHarness() {
  const bot1Home = makeRow(BOT_1_HOME, '')
  const bot2Home = makeRow(BOT_2_HOME, '')
  const bot1Worker = makeRow(BOT_1_WORKER, REPO_A)
  const ws1 = makeRow(WS_1, REPO_A)
  const ws2 = makeRow(WS_2, REPO_A)
  const ws3 = makeRow(WS_3, REPO_B)
  const floating = makeRow(FLOATING_TERMINAL_WORKTREE_ID, '')
  return createWindowOwnershipTestHarness({
    rows: [bot1Home, bot2Home, bot1Worker, ws1, ws2, ws3, floating],
    lineageById: { [BOT_1_WORKER]: lineageEdge(bot1Worker, bot1Home) },
    describeClaimTitle: (claim: WindowClaim) =>
      claim.kind === 'bot'
        ? claim.botId
        : claim.kind === 'workspace'
          ? (claim.workspaceKey.split('/').at(-1) ?? claim.workspaceKey)
          : claim.kind === 'project'
            ? claim.repoId
            : claim.groupId
  })
}

describe('mixed sidebar windows', () => {
  it('supports dropping a workspace into a bot window and a bot into a workspace window, while project windows refuse both', async () => {
    const { service, persisted, ptyHolders } = makeMixedHarness()
    service.bindPty('pty-ws1', workspaceIdentityOf(HOST, WS_1))
    service.bindPty('pty-bot2', workspaceIdentityOf(HOST, BOT_2_HOME))

    // 1. Workspace dropped into an existing bot window.
    const botWin = await service.claim(botClaim('bot-1', BOT_1_HOME), 'new-window', {
      cause: 'user'
    })
    expect(botWin.ok).toBe(true)
    if (!botWin.ok) {
      return
    }
    const wsIntoBot = await service.claim(
      wsClaim(WS_1),
      { windowKey: botWin.windowKey },
      {
        cause: 'user'
      }
    )
    expect(wsIntoBot).toEqual({ ok: true, windowKey: botWin.windowKey })
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(botWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_WORKER))).toBe(botWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(botWin.windowKey)
    expect(ptyHolders.get('pty-ws1')).toBe(botWin.windowKey)
    expect(service.describeWindowTitle(botWin.windowKey)).toBe('bot-1, a1')
    // Persisted payload uses downgrade-safe mixedClaims field.
    const botWinPayload = persisted.get(botWin.windowKey)
    expect(botWinPayload?.claims).toEqual([botClaim('bot-1', BOT_1_HOME)])
    expect(botWinPayload?.mixedClaims).toHaveLength(1)
    expect(decodeWindowOwnershipPayload(botWinPayload)?.claims).toHaveLength(2)

    // 2. Bot dropped into an existing workspace window.
    const wsWin = await service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    expect(wsWin.ok).toBe(true)
    if (!wsWin.ok) {
      return
    }
    const botIntoWs = await service.claim(
      botClaim('bot-2', BOT_2_HOME),
      { windowKey: wsWin.windowKey },
      { cause: 'user' }
    )
    expect(botIntoWs).toEqual({ ok: true, windowKey: wsWin.windowKey })
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(wsWin.windowKey)
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(wsWin.windowKey)
    expect(ptyHolders.get('pty-bot2')).toBe(wsWin.windowKey)
    expect(service.describeWindowTitle(wsWin.windowKey)).toBe('a2, bot-2')
    const wsWinPayload = persisted.get(wsWin.windowKey)
    expect(wsWinPayload?.claims.every((c) => c.kind === 'workspace')).toBe(true)
    expect(wsWinPayload?.mixedClaims).toEqual([{ index: 1, claim: botClaim('bot-2', BOT_2_HOME) }])

    // 3. Project windows stay project-only (refuse unrelated bots and unrelated workspaces).
    const projWin = await service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_B },
      'new-window',
      { cause: 'user' }
    )
    expect(projWin.ok).toBe(true)
    if (!projWin.ok) {
      return
    }
    expect(
      await service.claim(
        botClaim('bot-1', BOT_1_HOME),
        { windowKey: projWin.windowKey },
        {
          cause: 'user'
        }
      )
    ).toEqual({ ok: false, code: 'invalid_target' })
    expect(
      await service.claim(wsClaim(WS_1), { windowKey: projWin.windowKey }, { cause: 'user' })
    ).toEqual({ ok: false, code: 'invalid_target' })
  })

  it('keeps a mixed window open when its last bot moves out, and closes when its last non-floating item leaves', async () => {
    const { service, closedWindows, persisted } = makeMixedHarness()
    const win = await service.claim(botClaim('bot-1', BOT_1_HOME), 'new-window', { cause: 'user' })
    expect(win.ok).toBe(true)
    if (!win.ok) {
      return
    }
    expect(
      (await service.claim(wsClaim(WS_1), { windowKey: win.windowKey }, { cause: 'user' })).ok
    ).toBe(true)
    // Attach ephemeral floating terminal too — must never keep an empty mixed window alive.
    expect(
      (
        await service.claim(
          wsClaim(FLOATING_TERMINAL_WORKTREE_ID),
          { windowKey: win.windowKey },
          { cause: 'user' }
        )
      ).ok
    ).toBe(true)

    // Move the last bot out: window stays open with WS_1 promoted to primary and mixedClaims cleared.
    await service.release(win.windowKey, botClaim('bot-1', BOT_1_HOME))
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(MAIN_WINDOW_KEY)
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(win.windowKey)
    expect(service.describeWindowTitle(win.windowKey)).toBe('a1')
    expect(persisted.get(win.windowKey)?.mixedClaims).toBeUndefined()

    // Move the last non-floating item out: window closes despite the floating terminal.
    await service.release(win.windowKey, wsClaim(WS_1))
    expect(closedWindows).toEqual([win.windowKey])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
  })

  it('releases both bots and workspaces cleanly on manual close and on renderer crash', async () => {
    // 1. Manual close (with main closed -> main reopens).
    const closeHarness = makeMixedHarness()
    const win1 = await closeHarness.service.claim(botClaim('bot-1', BOT_1_HOME), 'new-window', {
      cause: 'user'
    })
    expect(win1.ok).toBe(true)
    if (!win1.ok) {
      return
    }
    await closeHarness.service.claim(
      wsClaim(WS_1),
      { windowKey: win1.windowKey },
      { cause: 'user' }
    )
    closeHarness.liveWindows.delete(MAIN_WINDOW_KEY)
    closeHarness.readyWindows.delete(MAIN_WINDOW_KEY)

    await closeHarness.service.handleWindowClosing(win1.windowKey, null)
    expect(closeHarness.service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(
      MAIN_WINDOW_KEY
    )
    expect(closeHarness.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
    expect(closeHarness.service.claimsSnapshot().claims).toEqual([])

    // 1b. Toolbar Move back on a mixed window when main is closed reopens main and releases all claims.
    const moveBackHarness = makeMixedHarness()
    const winMoveBack = await moveBackHarness.service.claim(
      botClaim('bot-1', BOT_1_HOME),
      'new-window',
      { cause: 'user' }
    )
    expect(winMoveBack.ok).toBe(true)
    if (!winMoveBack.ok) {
      return
    }
    await moveBackHarness.service.claim(
      wsClaim(WS_1),
      { windowKey: winMoveBack.windowKey },
      { cause: 'user' }
    )
    moveBackHarness.liveWindows.delete(MAIN_WINDOW_KEY)
    moveBackHarness.readyWindows.delete(MAIN_WINDOW_KEY)

    await moveBackHarness.service.release(winMoveBack.windowKey)
    expect(moveBackHarness.getMainReopenCount()).toBe(1)
    expect(moveBackHarness.service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(
      MAIN_WINDOW_KEY
    )
    expect(moveBackHarness.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)

    // 2. Renderer crash releases all claims of the mixed window back to Main.
    const crashHarness = makeMixedHarness()
    const win2 = await crashHarness.service.claim(wsClaim(WS_2), 'new-window', { cause: 'user' })
    expect(win2.ok).toBe(true)
    if (!win2.ok) {
      return
    }
    await crashHarness.service.claim(
      botClaim('bot-2', BOT_2_HOME),
      { windowKey: win2.windowKey },
      { cause: 'user' }
    )
    crashHarness.liveWindows.delete(win2.windowKey)
    crashHarness.readyWindows.delete(win2.windowKey)

    await crashHarness.service.handleWindowRendererGone(win2.windowKey)
    expect(crashHarness.service.ownerOf(workspaceIdentityOf(HOST, WS_2))).toBe(MAIN_WINDOW_KEY)
    expect(crashHarness.service.ownerOf(workspaceIdentityOf(HOST, BOT_2_HOME))).toBe(
      MAIN_WINDOW_KEY
    )
    expect(crashHarness.service.claimsSnapshot().claims).toEqual([])
  })

  it('keeps a mixed window open on surviving workspaces when bots are turned off, and restores mixed windows across restart', async () => {
    const h1 = makeMixedHarness()
    const win = await h1.service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    expect(win.ok).toBe(true)
    if (!win.ok) {
      return
    }
    await h1.service.claim(
      botClaim('bot-1', BOT_1_HOME),
      { windowKey: win.windowKey },
      {
        cause: 'user'
      }
    )
    const savedPayload = h1.persisted.get(win.windowKey)
    expect(savedPayload).toBeDefined()

    // Turning bots off drops only bot claims and leaves the window open on WS_1.
    await h1.service.dropAllBotClaims()
    expect(h1.closedWindows).toEqual([])
    expect(h1.service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(MAIN_WINDOW_KEY)
    expect(h1.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(win.windowKey)

    // Restart restore from the saved mixed payload restores both WS_1 and bot-1 in exact order.
    const h2 = makeMixedHarness()
    const pruned = await h2.service.beginRestore(
      Promise.resolve([
        {
          windowKey: win.windowKey,
          kind: 'workspace' as const,
          payload: savedPayload
        }
      ])
    )
    expect(pruned.restorable).toHaveLength(1)
    expect(pruned.restorable[0]?.payload.claims.map((c) => c.kind)).toEqual(['workspace', 'bot'])
    h2.liveWindows.add(win.windowKey)
    h2.readyWindows.add(win.windowKey)
    await h2.service.finishRestore(new Set([MAIN_WINDOW_KEY, win.windowKey]))
    expect(h2.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(win.windowKey)
    expect(h2.service.ownerOf(workspaceIdentityOf(HOST, BOT_1_HOME))).toBe(win.windowKey)
    expect(h2.service.ownerOf(workspaceIdentityOf(HOST, BOT_1_WORKER))).toBe(win.windowKey)
  })

  it('claims a workspace into an existing bot window with select: false without triggering selectWorkspace', async () => {
    const { service, selected } = makeMixedHarness()
    const botWin = await service.claim(botClaim('bot-1', BOT_1_HOME), 'new-window', {
      cause: 'user'
    })
    expect(botWin.ok).toBe(true)
    if (!botWin.ok) {
      return
    }
    selected.length = 0

    const res = await service.claim(
      wsClaim(WS_1),
      { windowKey: botWin.windowKey },
      { cause: 'user', select: false }
    )
    expect(res).toEqual({ ok: true, windowKey: botWin.windowKey })
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(botWin.windowKey)
    expect(selected).toEqual([])
  })

  it('drops only the deleted workspace from its window and closes the window only when nothing is left', async () => {
    const { service, closedWindows, persisted } = makeMixedHarness()
    const open = async (...claims: WindowClaim[]): Promise<string> => {
      const win = await service.claim(claims[0], 'new-window', { cause: 'user' })
      if (!win.ok) {
        throw new Error(win.code)
      }
      for (const claim of claims.slice(1)) {
        await service.claim(claim, { windowKey: win.windowKey }, { cause: 'user' })
      }
      return win.windowKey
    }
    const deleted = (workspaceKey: string): void =>
      service.itemGone({ kind: 'workspace', hostId: HOST, workspaceKey })
    const claimsOf = (windowKey: string) =>
      service
        .claimsSnapshot()
        .claims.find((entry) => entry.windowKey === windowKey)
        ?.claims.map((claim) => (claim.kind === 'workspace' ? claim.workspaceKey : claim.kind))

    const mixed = await open(wsClaim(WS_1), botClaim('bot-1', BOT_1_HOME), wsClaim(WS_2))
    const alone = await open(wsClaim(WS_3), wsClaim(FLOATING_TERMINAL_WORKTREE_ID))

    deleted(WS_1)
    await vi.waitFor(() => expect(claimsOf(mixed)).toEqual(['bot', WS_2]))
    deleted(WS_2)
    await vi.waitFor(() => expect(claimsOf(mixed)).toEqual(['bot']))
    expect(persisted.get(mixed)?.claims).toEqual([botClaim('bot-1', BOT_1_HOME)])
    expect(persisted.get(mixed)?.mixedClaims).toBeUndefined()
    expect(closedWindows).toEqual([])

    deleted(WS_3)
    await vi.waitFor(() => expect(closedWindows).toEqual([alone]))
    expect(claimsOf(alone)).toBeUndefined()
  })

  it('refuses Move Back, keeping the window, while something in it is still unsaved on the last pass', async () => {
    const { service, closedWindows, setOnRequestRelease } = makeMixedHarness()
    const win = await service.claim(botClaim('bot-1', BOT_1_HOME), 'new-window', { cause: 'user' })
    if (!win.ok) {
      throw new Error(win.code)
    }
    const arriving = [WS_1, WS_2, WS_3]
    setOnRequestRelease(async (windowKey) => {
      const next = windowKey === win.windowKey ? arriving.shift() : undefined
      if (next) {
        await service.claim(wsClaim(next), { windowKey }, { cause: 'user' })
      }
    })
    const released = await service.release(win.windowKey)
    expect(arriving).toEqual([])
    expect(released.ok).toBe(false)
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_3))).toBe(win.windowKey)
  })

  it('leaves everything in its window when Main closes during a move to Main', async () => {
    const { service, closedWindows, liveWindows, readyWindows, setOnRequestRelease } =
      makeMixedHarness()
    const win = await service.claim(wsClaim(WS_1), 'new-window', { cause: 'user' })
    if (!win.ok) {
      throw new Error(win.code)
    }
    setOnRequestRelease(() => {
      liveWindows.delete(MAIN_WINDOW_KEY)
      readyWindows.delete(MAIN_WINDOW_KEY)
    })
    expect((await service.release(win.windowKey)).ok).toBe(false)
    expect(closedWindows).toEqual([])
    expect(service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(win.windowKey)
  })
})

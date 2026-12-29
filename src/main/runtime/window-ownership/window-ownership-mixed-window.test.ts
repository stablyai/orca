import { describe, expect, it } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim
} from '#shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { lineageEdge } from '#shared/window-ownership/window-ownership.test-fixture'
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
  restoreRecord,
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
  it('keeps an unlisted child in its saved window across workspace migrations', async () => {
    const { service } = createWindowOwnershipTestHarness({ rows: [] })
    const offline = { ...wsClaim(WS_3), hostId: 'runtime:offline' } as const
    await service.beginRestore(Promise.resolve([restoreRecord('saved', offline)]), {
      [workspaceIdentityOf(HOST, WS_1)]: 'saved'
    })

    for (const [from, to] of [
      [WS_1, WS_2],
      [WS_2, WS_3],
      [WS_3, WS_1]
    ] as const) {
      service.migrateLocalWorktreeIds([[from, to]])
      await service.reconcileMembershipNow()
      expect(service.ownerOf(workspaceIdentityOf(HOST, from))).toBe(MAIN_WINDOW_KEY)
      expect(service.ownerOf(workspaceIdentityOf(HOST, to))).toBe('saved')
    }
  })

  it('releases a restored child listed after its parent moves back while another host is offline', async () => {
    const parent = makeRow(WS_1, REPO_A)
    const child = makeRow(WS_2, REPO_A)
    const id = workspaceIdentityOf(HOST, WS_2)
    const { service, rows, liveWindows, readyWindows } = createWindowOwnershipTestHarness({
      rows: [parent],
      lineageById: { [WS_2]: lineageEdge(child, parent) }
    })
    const offline = { ...wsClaim(WS_3), hostId: 'runtime:offline' } as const
    await service.beginRestore(Promise.resolve([restoreRecord('mixed', wsClaim(WS_1), offline)]), {
      [id]: 'mixed'
    })
    liveWindows.add('mixed')
    readyWindows.add('mixed')
    expect(service.ownerOf(id)).toBe('mixed')
    expect((await service.release('mixed', wsClaim(WS_1))).ok).toBe(true)
    rows.push(child)
    await service.reconcileMembershipNow()
    expect(service.ownerOf(id)).toBe(MAIN_WINDOW_KEY)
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

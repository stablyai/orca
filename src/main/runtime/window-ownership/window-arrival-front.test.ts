import { describe, expect, it } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type ProjectWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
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
  makeOwnershipRow,
  wsClaim
} from './window-ownership-service.test-fixture'

const PROJECT_A: ProjectWindowClaim = { kind: 'project', hostId: HOST, repoId: REPO_A }

function harness() {
  return createWindowOwnershipTestHarness({
    rows: [
      makeOwnershipRow(WS_1, REPO_A),
      makeOwnershipRow(WS_2, REPO_A),
      makeOwnershipRow(WS_3, REPO_B),
      makeOwnershipRow(BOT_1_HOME, ''),
      makeOwnershipRow(BOT_2_HOME, '')
    ]
  })
}

async function opened(h: ReturnType<typeof harness>, items: readonly WindowClaim[]) {
  const result =
    items.length === 1
      ? await h.service.claim(items[0], 'new-window', { cause: 'user' })
      : await h.service.claimBatch(items, 'new-window', { cause: 'user' })
  if (!result.ok) {
    throw new Error(result.code)
  }
  return result.windowKey
}

it.each([
  { kind: 'workspaces', items: [wsClaim(WS_1), wsClaim(WS_2)], first: WS_1, front: WS_2 },
  {
    kind: 'bots',
    items: [botClaim('bot-1', BOT_1_HOME), botClaim('bot-2', BOT_2_HOME)],
    first: BOT_1_HOME,
    front: BOT_2_HOME
  }
])('$kind moved together keep the one in front there, on every leg', async (moved) => {
  const { items, first, front } = moved
  const h = harness()
  h.setMainFront(front)
  const windowKey = await opened(h, items)
  const view = h.persisted.get(windowKey)?.view.activeWorkspace
  expect(view).toEqual({ hostId: HOST, workspaceKey: front })
  expect(h.selected.map(({ ref }) => ref.workspaceKey)).toEqual([front])

  const peer = await opened(h, [wsClaim(WS_3)])
  h.selected.length = 0
  await h.service.claimBatch(items, { windowKey: peer }, { cause: 'user' })
  expect(h.selected.map(({ ref }) => ref.workspaceKey)).toEqual([front])

  h.selected.length = 0
  await h.service.releaseItems(items, { targetWindowKey: MAIN_WINDOW_KEY })
  expect(h.selected.map(({ ref }) => ref.workspaceKey)).toEqual([first])
})

it('shows what was in front of a whole project that comes home, unless told to stay', async () => {
  for (const { select, shown } of [
    { select: undefined, shown: [WS_2] },
    { select: false, shown: [] }
  ]) {
    const h = harness()
    const windowKey = await opened(h, [PROJECT_A])
    h.service.updateWindowView(windowKey, { activeWorkspace: { hostId: HOST, workspaceKey: WS_2 } })
    h.selected.length = 0
    await h.service.release(windowKey, PROJECT_A, { targetWindowKey: MAIN_WINDOW_KEY, select })
    expect(h.selected.map(({ ref }) => ref.workspaceKey)).toEqual(shown)
  }
})

describe('work sent home without naming a window', () => {
  const view = (workspaceKey: string) => ({ activeWorkspace: { hostId: HOST, workspaceKey } })
  const shownIn = (h: ReturnType<typeof harness>) =>
    h.selected.map(({ windowKey, ref }) => [windowKey, ref.workspaceKey])

  it.each<{ kind: string; items: WindowClaim[]; front: string; item?: WindowClaim }>([
    { kind: 'a bot', items: [botClaim('bot-1', BOT_1_HOME)], front: BOT_1_HOME },
    { kind: 'a project', items: [PROJECT_A], front: WS_2 },
    { kind: 'several workspaces', items: [wsClaim(WS_1), wsClaim(WS_2)], front: WS_2 }
  ])('main shows what was in front of $kind and takes the keyboard', async ({ items, front }) => {
    const h = harness()
    const windowKey = await opened(h, items)
    h.setMainFront(WS_3)
    h.service.updateWindowView(windowKey, view(front))
    h.selected.length = h.focused.length = 0
    await h.service.release(windowKey)
    expect(shownIn(h)).toEqual([[MAIN_WINDOW_KEY, front]])
    expect(h.focused).toEqual([{ windowKey: MAIN_WINDOW_KEY, mode: 'focus' }])
  })

  it.each(['close', 'agent', 'automatic'])('main stays as it is: %s', async (how) => {
    const h = harness()
    const windowKey = await opened(h, [wsClaim(WS_1)])
    h.selected.length = h.focused.length = 0
    await (how === 'close'
      ? h.service.handleWindowClosing(windowKey, null)
      : h.service.release(
          windowKey,
          undefined,
          how === 'agent' ? { cause: 'agent' } : { select: false }
        ))
    expect(h.service.ownerOf(workspaceIdentityOf(HOST, WS_1))).toBe(MAIN_WINDOW_KEY)
    expect([h.selected, h.focused]).toEqual([[], []])
  })

  it('shows each in the window it goes back to, and the keyboard follows what was in front', async () => {
    const h = harness()
    const project = await opened(h, [PROJECT_A])
    const pair = await opened(h, [wsClaim(WS_3), wsClaim(WS_1)])
    h.service.updateWindowView(pair, view(WS_1))
    h.selected.length = h.focused.length = 0
    await h.service.release(pair)
    expect(shownIn(h).sort()).toEqual(
      [
        [MAIN_WINDOW_KEY, WS_3],
        [project, WS_1]
      ].sort()
    )
    expect(h.focused).toEqual([{ windowKey: project, mode: 'focus' }])
  })

  it.each([
    { main: WS_3, shown: [] },
    { main: 'repo-b::/work/gone', shown: [[MAIN_WINDOW_KEY, WS_1]] }
  ])('several windows at once leave main on $main if it still exists', async ({ main, shown }) => {
    const h = harness()
    await opened(h, [wsClaim(WS_1)])
    await opened(h, [wsClaim(WS_2)])
    h.setMainFront(main)
    h.selected.length = 0
    await h.service.releaseItems([wsClaim(WS_1), wsClaim(WS_2)])
    expect(shownIn(h)).toEqual(shown)
  })
})

describe('a move an agent asks for', () => {
  const [A, B] = [wsClaim(WS_1), wsClaim(WS_2)]
  type Run = (
    h: ReturnType<typeof harness>,
    peer: string,
    opts: { cause: 'user' | 'agent'; select?: boolean }
  ) => Promise<unknown>
  const paths: { path: string; run: Run; to?: string }[] = [
    { path: 'claim', run: (h, peer, opts) => h.service.claim(A, { windowKey: peer }, opts) },
    {
      path: 'claim of several',
      run: (h, peer, opts) => h.service.claimBatch([A, B], { windowKey: peer }, opts)
    },
    {
      path: 'claim of what is already there',
      run: (h, peer, opts) => h.service.claim(wsClaim(WS_3), { windowKey: peer }, opts)
    },
    {
      path: 'release',
      to: MAIN_WINDOW_KEY,
      run: (h, peer, opts) =>
        h.service.release(peer, wsClaim(WS_3), { targetWindowKey: MAIN_WINDOW_KEY, ...opts })
    },
    {
      path: 'release of several',
      to: MAIN_WINDOW_KEY,
      run: (h, _peer, opts) =>
        h.service.releaseItems([wsClaim(WS_3)], { targetWindowKey: MAIN_WINDOW_KEY, ...opts })
    }
  ]
  const move = async (run: Run, opts: Parameters<Run>[2]) => {
    const h = harness()
    const peer = await opened(h, [wsClaim(WS_3)])
    h.selected.length = 0
    h.focused.length = 0
    expect(await run(h, peer, opts)).toMatchObject({ ok: true })
    return { peer, shown: h.selected.length > 0, focused: h.focused }
  }

  it.each(paths)('leaves an open window as it is: $path', async ({ run, to }) => {
    const quiet = await move(run, { cause: 'agent' })
    expect(quiet.shown).toBe(false)
    expect(quiet.focused).toEqual([{ windowKey: to ?? quiet.peer, mode: 'show-inactive' }])

    const asked = await move(run, { cause: 'agent', select: true })
    expect(asked.shown).toBe(true)
    expect(asked.focused[0]?.mode).toBe('show-inactive')

    const user = await move(run, { cause: 'user' })
    expect(user.shown).toBe(true)
    expect(user.focused[0]?.mode).toBe('focus')
  })

  it.each([true, false])('reopens a closed main window in the background: %s', async (agent) => {
    const h = harness()
    const peer = await opened(h, [A])
    h.liveWindows.delete(MAIN_WINDOW_KEY)
    h.readyWindows.delete(MAIN_WINDOW_KEY)
    await h.service.release(peer, undefined, { cause: agent ? 'agent' : 'user' })
    expect(h.mainOpens).toEqual([agent])
  })
})

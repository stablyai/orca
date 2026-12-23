import { expect, it } from 'vitest'
import {
  MAIN_WINDOW_KEY,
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

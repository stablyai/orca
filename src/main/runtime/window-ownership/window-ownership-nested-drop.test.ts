import { expect, it } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveActions } from '../../../shared/window-ownership/window-move-planner'
import { lineageEdge } from '../../../shared/window-ownership/window-ownership.test-fixture'
import {
  createWindowOwnershipTestHarness,
  makeOwnershipRow,
  wsClaim
} from './window-ownership-service.test-fixture'

const rows = ['parent', 'child', 'grandchild', 'other'].map((name) =>
  makeOwnershipRow(`repo-a::/${name}`, 'repo-a')
)
const lineageById = {
  [rows[1].id]: lineageEdge(rows[1], rows[0]),
  [rows[2].id]: lineageEdge(rows[2], rows[1])
}
const claimOf = (name: string) => wsClaim(`repo-a::/${name}`)
const HOME = { parent: 'main', child: 'main', grandchild: 'main', other: 'main' }

/** Rows dragged from one window to another, planned from main's own snapshot. */
function open(saved = true) {
  const { service, closedWindows } = createWindowOwnershipTestHarness({
    rows,
    ...(saved ? { lineageById } : {})
  })
  const plan = (names: readonly string[], from: string, to: string | null) => {
    const items = names.map((name) => ({ claim: claimOf(name) }))
    return planWindowMoveActions(items, service.claimsSnapshot(), to, from).map(
      ({ action }) => action
    )
  }
  return {
    closedWindows,
    plan,
    /** Claims each in turn, as separate moves; all end up in the first one's window. */
    gather: async (names: readonly string[]) => {
      let windowKey: string | null = null
      for (const name of names) {
        const target: 'new-window' | { windowKey: string } = windowKey
          ? { windowKey }
          : 'new-window'
        const result = await service.claim(claimOf(name), target, { cause: 'user' })
        windowKey = result.ok ? result.windowKey : windowKey
      }
      return windowKey!
    },
    moveOut: (names: readonly string[]) =>
      service.claimBatch(names.map(claimOf), 'new-window', {
        cause: 'user',
        sourceWindowKey: MAIN_WINDOW_KEY
      }),
    moveBack: async (names: readonly string[], from: string) =>
      (
        await service.releaseItems(names.map(claimOf), {
          sourceWindowKey: from,
          targetWindowKey: MAIN_WINDOW_KEY
        })
      ).ok,
    owners: () =>
      Object.fromEntries(
        rows.map(({ id }) => [
          id.split('/').at(-1),
          service.ownerOf(workspaceIdentityOf('local', id))
        ])
      )
  }
}

it.each([
  { dragged: ['parent', 'child'], claimed: ['parent'] },
  { dragged: ['parent', 'child'], claimed: ['child', 'parent'] },
  { dragged: ['parent', 'child', 'grandchild'], claimed: ['grandchild', 'child', 'parent'] },
  { dragged: ['parent', 'grandchild'], claimed: ['grandchild', 'parent'] }
])('takes $dragged back to main together when $claimed are claimed', async (row) => {
  const w = open()
  const second = await w.gather(row.claimed)

  expect(w.plan(row.dragged, second, MAIN_WINDOW_KEY)).toEqual(['release'])
  expect(await w.moveBack(row.dragged, second)).toBe(true)
  expect(w.owners()).toEqual(HOME)
  expect(w.closedWindows).toEqual([second])
})

it('refuses rows whose parent stays behind, and moves none of them', async () => {
  const w = open()
  const second = await w.gather(['grandchild', 'parent', 'other'])
  const before = w.owners()

  for (const dragged of [['child'], ['grandchild'], ['child', 'other'], ['child', 'grandchild']]) {
    expect(w.plan(dragged, second, MAIN_WINDOW_KEY)).toContain('refuse')
    expect(await w.moveBack(dragged, second)).toBe(false)
  }
  expect(w.owners()).toEqual(before)
})

it.each([true, false])('takes a nested row along both ways, nesting saved: %s', async (saved) => {
  const w = open(saved)
  const both = ['parent', 'child']

  expect(w.plan(both, MAIN_WINDOW_KEY, null)).toEqual(['new-window', 'new-window'])
  const moved = await w.moveOut(both)
  const second = moved.ok ? moved.windowKey : 'refused'
  expect(w.owners()).toMatchObject({ parent: second, child: second })

  expect(w.plan(both, second, MAIN_WINDOW_KEY)).not.toContain('refuse')
  expect(await w.moveBack(both, second)).toBe(true)
  expect(w.owners()).toEqual(HOME)
})

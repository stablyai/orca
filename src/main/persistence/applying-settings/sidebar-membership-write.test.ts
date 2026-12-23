import { expect, it } from 'vitest'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import { saveSidebarMemberships } from './sidebar-membership-write'
import { rewriteWslMoveUiRouting } from '../moving-wsl-projects/desktop-state/wsl-move-ui-routing-rewrite'
import type { WslMoveRewriteScope } from '../moving-wsl-projects/desktop-state/wsl-move-rewrite-scope'

const placement = {
  hostId: 'local',
  repoId: 'api',
  groupId: 'demo',
  groupHostId: 'runtime:build',
  order: 3
} as const

it('rejects an overlapping window snapshot and keeps the last durable placement on a failed write', async () => {
  const ui = getDefaultUIState()
  let fail = false
  const store = {
    getUI: () => ui,
    updateUI: (patch: Partial<typeof ui>) => {
      Object.assign(ui, patch)
    },
    flushPendingOrThrowAsync: async () => {
      if (fail) {
        throw new Error('disk full')
      }
    }
  }
  const first = saveSidebarMemberships(store, { expected: [], entries: [placement] })
  const second = saveSidebarMemberships(store, {
    expected: [],
    entries: [{ ...placement, repoId: 'other' }]
  })
  expect((await first).saved).toBe(true)
  expect(await second).toEqual({ saved: false, entries: [placement] })
  fail = true
  await expect(
    saveSidebarMemberships(store, { expected: [placement], entries: [] })
  ).rejects.toThrow('disk full')
  expect(ui.projectGroupMembershipOverrides).toEqual([placement])
})

it('adds WSL placement once while preserving local undo and unrelated registrations', () => {
  const scope: WslMoveRewriteScope = {
    destinationHostId: 'runtime:wsl',
    repoInScope: (id) => id === 'api',
    inScope: () => false,
    path: (x) => x,
    worktreeId: (x) => x
  }
  const ui = getDefaultUIState()
  const other = { ...placement, repoId: 'other' }
  ui.projectGroupMembershipOverrides = [placement, other]
  const next = rewriteWslMoveUiRouting(ui, scope)
  expect(next.projectGroupMembershipOverrides).toEqual([
    placement,
    { ...placement, hostId: 'runtime:wsl' },
    other
  ])
  expect(
    rewriteWslMoveUiRouting({ ...ui, ...next }, scope).projectGroupMembershipOverrides
  ).toBeUndefined()
})

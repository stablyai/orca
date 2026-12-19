import { expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveCreationTarget } from './tab-group-state'

function measure(workspaces: number, groupId: string) {
  const ids = [
    ...Array.from({ length: workspaces }, (_, i) => `wt-${i}`),
    FLOATING_TERMINAL_WORKTREE_ID
  ]
  const groups: Record<string, TabGroup[]> = Object.fromEntries(
    ids.map((id) => [id, [{ id: `${id}-group`, worktreeId: id, activeTabId: null, tabOrder: [] }]])
  )
  let enumerations = 0
  const groupsByWorktree = new Proxy(groups, {
    ownKeys(target) {
      enumerations++
      return Reflect.ownKeys(target)
    }
  })
  const target = resolveCreationTarget({ groupsByWorktree, activeWorktreeId: 'wt-0' }, groupId)
  return { enumerations, worktreeId: target.worktreeId }
}

it.each([
  ['wt-0-group', 'wt-0'],
  [`${FLOATING_TERMINAL_WORKTREE_ID}-group`, FLOATING_TERMINAL_WORKTREE_ID]
])('resolves %s without enumerating workspaces at any count', (groupId, owner) => {
  expect(measure(75, groupId)).toEqual({ enumerations: 0, worktreeId: owner })
  expect(measure(750, groupId)).toEqual({ enumerations: 0, worktreeId: owner })
})

it('still finds an inactive workspace group', () => {
  expect(measure(75, 'wt-40-group').worktreeId).toBe('wt-40')
})

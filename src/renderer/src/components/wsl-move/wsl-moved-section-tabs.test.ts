import { describe, expect, it } from 'vitest'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { selectStableWslMovedTabs } from './wsl-moved-section-tabs'

function moved(id: string): WslMovedProject {
  return {
    kind: 'repo',
    id,
    displayName: id,
    path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
    distro: 'Ubuntu'
  }
}

describe('the moved section’s tab input', () => {
  const projects = [moved('p1')]
  const movedKey = 'p1::/home/dev/p1'
  const movedTabs = [makeStructuredChatTab({ id: 'c1', worktreeId: movedKey, entityId: 's1' })]

  it('keeps the same object when only another workspace’s tabs change', () => {
    const first = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, 'other::/x': [] })
    const second = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, 'other::/x': [] })
    expect(second).toBe(first)
    const changed = selectStableWslMovedTabs(projects, {
      [movedKey]: [...movedTabs],
      'other::/x': []
    })
    expect(changed).not.toBe(first)
  })

  it('returns a new object when a project is added to or removed from the move journal', () => {
    const tabs = { [movedKey]: movedTabs }
    const before = selectStableWslMovedTabs(projects, tabs)
    const added = selectStableWslMovedTabs([...projects, moved('p9')], tabs)
    expect(added).not.toBe(before)
    expect(selectStableWslMovedTabs([], tabs)).toEqual({})
  })

  it('returns a new object without a moved workspace whose tabs went away', () => {
    const otherKey = 'p1::/home/dev/p1-b'
    const both = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, [otherKey]: [] })
    const one = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs })
    expect(one).not.toBe(both)
    expect(Object.keys(one)).toEqual([movedKey])
  })
})

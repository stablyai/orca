import { describe, expect, it } from 'vitest'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const GROUPS = {
  groups: [{ id: 'g1', name: '  stage4 ', createdAt: 1 }],
  groupIdByTabId: { 'tab-a': 'g1', 'tab-b': 'missing' }
}

describe('task groups written with worktree meta', () => {
  it('stores a normalized set and keeps a clear as an empty set', () => {
    const saved = mergeWorktreeMetaForWrite(undefined, { agentTaskGroups: GROUPS })
    expect(saved.agentTaskGroups).toEqual({
      groups: [{ id: 'g1', name: 'stage4', createdAt: 1 }],
      groupIdByTabId: { 'tab-a': 'g1' }
    })
    expect(mergeWorktreeMetaForWrite(saved, { comment: 'x' }).agentTaskGroups).toEqual(
      saved.agentTaskGroups
    )
    // Why: an empty set tells devices the host cleared its groups; an absent one means never set.
    const cleared = { groups: [], groupIdByTabId: {} }
    expect(mergeWorktreeMetaForWrite(saved, { agentTaskGroups: null }).agentTaskGroups).toEqual(
      cleared
    )
    expect(
      mergeWorktreeMetaForWrite(saved, { agentTaskGroups: { groups: [], groupIdByTabId: {} } })
        .agentTaskGroups
    ).toEqual(cleared)
    expect(mergeWorktreeMetaForWrite(undefined, { comment: 'x' })).not.toHaveProperty(
      'agentTaskGroups'
    )
  })
})

describe('a device moving its older groups to the host', () => {
  const OLDER = { groups: [{ id: 'old', name: 'device copy', createdAt: 1 }], groupIdByTabId: {} }
  const EDITED = {
    groups: [{ id: 'new', name: 'saved meanwhile', createdAt: 2 }],
    groupIdByTabId: {}
  }
  const move = { agentTaskGroups: OLDER, agentTaskGroupsUnlessSet: true as const }

  it("keeps another client's edit that landed before the delayed move", () => {
    // Client A starts its move; client B saves an edit first; A's write lands last.
    const afterEdit = mergeWorktreeMetaForWrite(undefined, { agentTaskGroups: EDITED })
    const afterMove = mergeWorktreeMetaForWrite(afterEdit, move)
    expect(afterMove.agentTaskGroups).toEqual(EDITED)
    expect(afterMove).not.toHaveProperty('agentTaskGroupsUnlessSet')
  })

  it('keeps a set another client emptied', () => {
    const cleared = mergeWorktreeMetaForWrite(undefined, { agentTaskGroups: null })
    expect(mergeWorktreeMetaForWrite(cleared, move).agentTaskGroups).toEqual({
      groups: [],
      groupIdByTabId: {}
    })
  })

  it('stores the moved set when the host has none yet', () => {
    const listed = mergeWorktreeMetaForWrite(undefined, { comment: 'x' })
    const moved = mergeWorktreeMetaForWrite(listed, { ...move, comment: 'y' })
    expect(moved.agentTaskGroups).toEqual(OLDER)
    // Only the group set is conditional; the rest of the write still applies.
    expect(moved.comment).toBe('y')
    expect(moved).not.toHaveProperty('agentTaskGroupsUnlessSet')
  })
})

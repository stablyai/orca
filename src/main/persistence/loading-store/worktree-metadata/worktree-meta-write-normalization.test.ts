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

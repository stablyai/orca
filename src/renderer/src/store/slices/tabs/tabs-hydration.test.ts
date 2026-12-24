import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'
import { buildHydratedTabState } from './tabs-hydration'

const WORKTREE = FLOATING_TERMINAL_WORKTREE_ID
const GROUP = 'g1'

function tab(id: string, contentType: Tab['contentType'], sortOrder: number): Tab {
  return makeUnifiedTab({
    id,
    worktreeId: WORKTREE,
    groupId: GROUP,
    contentType,
    sortOrder,
    createdAt: sortOrder
  })
}

describe('restore of duplicate editor-family tabs', () => {
  it('folds same-file tabs per content type and repoints the group at the kept ones', () => {
    const ids = [
      'editor-1',
      'diff-1',
      'conflict-review-1',
      'editor-2',
      'diff-2',
      'conflict-review-2'
    ]
    const contentTypes = ['editor', 'diff', 'conflict-review'] as const
    const hydrated = buildHydratedTabState(
      {
        ...getDefaultWorkspaceSession(),
        unifiedTabs: {
          [WORKTREE]: ids.map((id, index) => ({
            ...tab(id, contentTypes[index % 3]!, index),
            entityId: 'app.ts'
          }))
        },
        tabGroups: {
          [WORKTREE]: [
            makeTabGroup({
              id: GROUP,
              worktreeId: WORKTREE,
              tabOrder: ids,
              activeTabId: 'diff-2',
              recentTabIds: ['conflict-review-2', 'diff-2']
            })
          ]
        }
      },
      new Set([WORKTREE]),
      () => true
    )
    const kept = ['editor-1', 'diff-1', 'conflict-review-1']
    expect(hydrated.unifiedTabsByWorktree[WORKTREE]?.map((entry) => entry.id)).toEqual(kept)
    expect(hydrated.groupsByWorktree[WORKTREE]?.[0]).toMatchObject({
      tabOrder: kept,
      activeTabId: 'diff-1',
      recentTabIds: ['conflict-review-1', 'diff-1']
    })
  })
})

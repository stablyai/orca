// An open item page's PR workspaces refresh whatever host the left sidebar is filtered to.
import { describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { visibleReviewWorktreeIdsForState } from './use-visible-review-refresh-reporting'

const LOCAL_ID = 'repo1::/repo1/worker'

function seeded(source: 'item' | 'sidebar') {
  const store = createTestStore()
  seedStore(store, {
    worktreesByRepo: {
      repo1: [makeWorktree({ id: LOCAL_ID, repoId: 'repo1', path: '/repo1/worker' })]
    },
    visibleWorkspaceHostIds: ['runtime:other-host']
  })
  if (source === 'item') {
    store.getState().setVisibleItemPageReviewWorktreeIds([LOCAL_ID])
  } else {
    store.getState().setVisibleReviewCardWorktreeIds([LOCAL_ID])
  }
  return store.getState()
}

describe('item page review visibility under a sidebar host filter', () => {
  it('keeps item-page workspaces on another host and still filters sidebar rows', () => {
    expect(visibleReviewWorktreeIdsForState(seeded('item'))).toEqual([LOCAL_ID])
    expect(visibleReviewWorktreeIdsForState(seeded('sidebar'))).toEqual([])
  })
})

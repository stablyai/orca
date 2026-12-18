import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  removeStillStaleWorktreeMeta,
  type StaleWorktreeMetaCandidate,
  WORKTREE_META_GC_GRACE_MS
} from './stale-worktree-meta-gc'

const NOW = 1 + WORKTREE_META_GC_GRACE_MS

function idleMeta(): WorktreeMeta {
  return {
    displayName: '',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

describe('removeStillStaleWorktreeMeta', () => {
  it('drops the metadata and identity aliases of every removed row', () => {
    const repo: Repo = {
      id: 'r1',
      path: '/workspace/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0
    }
    const state = getDefaultPersistedState('/home/test')
    state.repos = [repo]
    state.worktreeIdentityAliases = {}
    state.worktreeMetaByIdentity = {}
    const keptKey = 'r1::/workspace/kept'
    const rows = [
      { key: 'r1::/workspace/gone-a', id: 'id-a' },
      { key: 'r1::/workspace/gone-b', id: 'id-b' },
      { key: keptKey, id: 'id-kept' }
    ]
    const deleted: StaleWorktreeMetaCandidate[] = []
    for (const { key, id } of rows) {
      const meta = idleMeta()
      state.worktreeMeta[key] = meta
      state.worktreeIdentityAliases[composeWorktreeHostIdentity('local', key)] = [id]
      state.worktreeMetaByIdentity[id] = meta
      if (key !== keptKey) {
        deleted.push({ key, meta, repo, worktreePath: key.slice('r1::'.length) })
      }
    }

    expect(removeStillStaleWorktreeMeta(state, deleted, NOW)).toEqual([
      'r1::/workspace/gone-a',
      'r1::/workspace/gone-b'
    ])

    expect(Object.keys(state.worktreeMeta)).toEqual([keptKey])
    expect(Object.keys(state.worktreeIdentityAliases)).toEqual([
      composeWorktreeHostIdentity('local', keptKey)
    ])
    expect(Object.keys(state.worktreeMetaByIdentity)).toEqual(['id-kept'])
  })
})

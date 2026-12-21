import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  loadNoWslMoves,
  seedRecordedWslMove
} from '../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { markWslMovedChatRecordUnreadable } from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import {
  findDeletedStaleWorktreeMeta,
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

describe('findDeletedStaleWorktreeMeta and moved WSL repos', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup()
    }
    vi.restoreAllMocks()
  })
  // A row-less moved repo's checkout behind a drive unmapped since reads as a missing folder.
  const missing = join(tmpdir(), `orca-gc-unmapped-${process.pid}-${Date.now()}`)
  const orphanState = (repoId: string) => {
    const state = getDefaultPersistedState('/home/test')
    state.worktreeMeta[`${repoId}::${missing}`] = idleMeta()
    return state
  }

  it('keeps a recorded moved repo row-less checkout metadata', async () => {
    cleanups.push((await seedRecordedWslMove()).cleanup)

    expect(await findDeletedStaleWorktreeMeta(orphanState('repo-1'), NOW)).toEqual([])
    expect(await findDeletedStaleWorktreeMeta(orphanState('other'), NOW)).toHaveLength(1)
  })

  it('keeps row-less checkout metadata while the moved-chat record is unreadable', async () => {
    cleanups.push(loadNoWslMoves())
    expect(await findDeletedStaleWorktreeMeta(orphanState('other'), NOW)).toHaveLength(1)

    markWslMovedChatRecordUnreadable()

    expect(await findDeletedStaleWorktreeMeta(orphanState('other'), NOW)).toEqual([])
  })
})

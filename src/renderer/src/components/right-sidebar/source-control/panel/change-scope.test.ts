import { describe, expect, it } from 'vitest'
import type {
  GitHistoryItem,
  GitHistoryResult
} from '../../../../../../shared/git/history/git-history-types'
import {
  clearRememberedChangeScope,
  commitScopeFromPage,
  filterHistoryCommits,
  listsRecentCommits,
  readRememberedChangeScope,
  rememberChangeScope,
  provesPickedCommitGone
} from './change-scope'

function item(id: string): GitHistoryItem {
  return { id, parentIds: [], subject: id, message: id }
}

function page(
  ids: string[],
  {
    head = 'h1',
    baseOid,
    hasMore = false
  }: { head?: string; baseOid?: string; hasMore?: boolean } = {}
): GitHistoryResult {
  return {
    items: ids.map(item),
    currentRef: { id: 'refs/heads/feature', name: 'feature', revision: head },
    ...(baseOid
      ? {
          branch: {
            baseRef: { id: 'refs/remotes/origin/main', name: 'origin/main', revision: baseOid },
            ahead: ids.length,
            behind: 0,
            unpushed: 0
          }
        }
      : {}),
    hasIncomingChanges: false,
    hasOutgoingChanges: false,
    hasMore,
    limit: 50
  }
}

function pickFrom(source: GitHistoryResult, id: string) {
  const scope = commitScopeFromPage(item(id), source)
  if (scope.kind !== 'commit') {
    throw new Error('expected a commit scope')
  }
  return scope
}

describe('filterHistoryCommits', () => {
  const commits: GitHistoryItem[] = [
    { id: 'a1b2c3d', parentIds: [], subject: 'Café 한글 fix', message: '', author: 'José' },
    {
      id: 'e4f5a6b',
      parentIds: [],
      subject: 'Crème fix'.normalize('NFD'),
      message: '',
      author: 'Zoë'.normalize('NFD')
    }
  ]
  const ids = (query: string) => filterHistoryCommits(commits, query).map((commit) => commit.id)

  it('matches subjects and authors across composed and decomposed spellings', () => {
    expect(ids('café'.normalize('NFD'))).toEqual(['a1b2c3d'])
    expect(ids('한글'.normalize('NFD'))).toEqual(['a1b2c3d'])
    expect(ids('josé'.normalize('NFD'))).toEqual(['a1b2c3d'])
    expect(ids('crème')).toEqual(['e4f5a6b'])
    expect(ids('zoë')).toEqual(['e4f5a6b'])
    expect(ids('other')).toEqual([])
  })
})

describe('provesPickedCommitGone', () => {
  const picked = pickFrom(page(['c2', 'c1'], { baseOid: 'b1' }), 'c1')

  it('proves a reset or rebase from a complete page for the current HEAD and base', () => {
    expect(provesPickedCommitGone(picked, page(['c3'], { head: 'h2', baseOid: 'b1' }), 'h2')).toBe(
      true
    )
  })

  it('keeps the pick when a new commit only pushes it off a full page', () => {
    const full = page(['c3', 'c2'], { head: 'h2', baseOid: 'b1', hasMore: true })
    expect(provesPickedCommitGone(picked, full, 'h2')).toBe(false)
  })

  it('keeps the pick when the base moved or the page is for another HEAD', () => {
    expect(provesPickedCommitGone(picked, page(['c3'], { head: 'h2', baseOid: 'b2' }), 'h2')).toBe(
      false
    )
    expect(provesPickedCommitGone(picked, page(['c3'], { head: 'h2', baseOid: 'b1' }), 'h3')).toBe(
      false
    )
    expect(provesPickedCommitGone(picked, page(['c3'], { head: 'h2', baseOid: 'b1' }), null)).toBe(
      false
    )
  })

  it('uses a complete plain HEAD page only for a pick from a plain page', () => {
    const plainPick = pickFrom(page(['c2', 'c1']), 'c1')
    expect(provesPickedCommitGone(plainPick, page(['c3'], { head: 'h2' }), 'h2')).toBe(true)
    expect(provesPickedCommitGone(picked, page(['c3'], { head: 'h2' }), 'h2')).toBe(false)
  })
})

describe('remembered scope ownership', () => {
  it('restores a scope only for its worktree and execution owner', () => {
    const pick = pickFrom(page(['c1']), 'c1')
    rememberChangeScope('A', pick, 'host-a')
    expect(readRememberedChangeScope('A', 'host-a')).toBe(pick)
    expect(readRememberedChangeScope('A', 'host-b')).toEqual({ kind: 'all' })
    expect(readRememberedChangeScope('B', 'host-a')).toEqual({ kind: 'all' })
  })

  it('keeps each folder section pick until the session clears them', () => {
    const pickA = pickFrom(page(['c2']), 'c2')
    const pick = pickFrom(page(['c1']), 'c1')
    rememberChangeScope('repo-a', pickA, 'local')
    rememberChangeScope('repo-b', pick, 'local')
    expect(readRememberedChangeScope('repo-a', 'local')).toBe(pickA)
    expect(readRememberedChangeScope('repo-b', 'local')).toBe(pick)

    clearRememberedChangeScope()
    expect(readRememberedChangeScope('repo-a', 'local')).toEqual({ kind: 'all' })
    expect(readRememberedChangeScope('repo-b', 'local')).toEqual({ kind: 'all' })
  })
})

describe('listsRecentCommits', () => {
  it('matches the host cut, so the label is settled before any page loads', () => {
    expect(listsRecentCommits('origin/main', 'feature/x')).toBe(false)
    expect(listsRecentCommits('refs/remotes/origin/main', 'feature')).toBe(false)
    expect(listsRecentCommits('origin/main', 'main')).toBe(true)
    expect(listsRecentCommits('refs/remotes/origin/feature/x', 'feature/x')).toBe(true)
    expect(listsRecentCommits('main', 'main')).toBe(true)
    expect(listsRecentCommits(null, 'feature')).toBe(true)
    expect(listsRecentCommits('origin/main', '')).toBe(true)
  })
})

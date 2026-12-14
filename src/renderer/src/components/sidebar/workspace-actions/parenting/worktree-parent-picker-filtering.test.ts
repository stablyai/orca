import { describe, expect, it } from 'vitest'
import { makeWorktree } from '../../../../store/slices/worktrees/worktree.test-fixture'
import { filterWorktreeParentCandidates } from './worktree-parent-picker-filtering'

describe('filterWorktreeParentCandidates', () => {
  const candidates = [
    makeWorktree({
      id: 'r1::/Users/me/Café',
      repoId: 'r1',
      path: '/Users/me/Café'.normalize('NFD'),
      displayName: 'Café'.normalize('NFD')
    }),
    makeWorktree({
      id: 'r2::/Users/me/한글',
      repoId: 'r2',
      path: '/Users/me/한글'.normalize('NFD'),
      displayName: '한글'.normalize('NFD')
    }),
    makeWorktree({ id: 'r3::/Users/me/other', repoId: 'r3', displayName: 'other' })
  ]
  const ids = (query: string) =>
    filterWorktreeParentCandidates(candidates, query).map((candidate) => candidate.repoId)

  it('matches names macOS stores decomposed when the query is typed composed', () => {
    expect(ids('café')).toEqual(['r1'])
    expect(ids('한글')).toEqual(['r2'])
    expect(ids('other')).toEqual(['r3'])
  })
})

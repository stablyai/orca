import { describe, expect, it } from 'vitest'
import { getWorktreeCardVisibleTitle } from './worktree-card-title-display'

const pinnedPrimary = {
  storedDisplayName: 'main',
  displayNameMode: undefined,
  branchName: 'main',
  branchTitleFallback: 'orca'
}

describe('getWorktreeCardVisibleTitle', () => {
  it.each([true, false])(
    'puts a linked title ahead of the project fallback (new style: %s)',
    (newCardStyle) => {
      expect(
        getWorktreeCardVisibleTitle({ ...pinnedPrimary, newCardStyle, jiraIssueTitle: 'Fix login' })
      ).toBe('Fix login')
    }
  )

  it('uses the project name when nothing else names a pinned primary checkout', () => {
    expect(getWorktreeCardVisibleTitle({ ...pinnedPrimary, newCardStyle: false })).toBe('orca')
  })

  it('keeps the stored name on classic cards without a fallback', () => {
    expect(
      getWorktreeCardVisibleTitle({
        ...pinnedPrimary,
        branchTitleFallback: undefined,
        newCardStyle: false,
        jiraIssueTitle: 'Fix login'
      })
    ).toBe('main')
  })
})

import { describe, expect, it } from 'vitest'
import { buildJiraBranchName } from './jira-issue-workspace-actions'

describe('buildJiraBranchName', () => {
  it('drops the hyphen left at the end when the title is cut after a word', () => {
    expect(
      buildJiraBranchName({
        key: 'SHOP-482',
        title: 'Mobile app crashes on launch when the saved session token has expired'
      })
    ).toBe('shop-482-mobile-app-crashes-on-launch-when-the-saved-session')
  })

  it('folds accented letters the way the workspace name does', () => {
    expect(buildJiraBranchName({ key: 'ABC-12', title: 'Café menu crash' })).toBe(
      'abc-12-cafe-menu-crash'
    )
  })
})

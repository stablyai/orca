import { expect, it } from 'vitest'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import { getClaudeContinueBusySessionsSearchEntry } from './claude/claude-continue-busy-sessions-setting'

it('shows the Claude section when the search names the carry-on setting by its title', () => {
  const { title } = getClaudeContinueBusySessionsSearchEntry()
  expect(matchesSettingsSearch(title, getAccountsClaudeSearchEntries())).toBe(true)
})

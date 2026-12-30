import { expect, it } from 'vitest'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsPaneSearchEntries } from './accounts-search'

it('matches multi-word threshold queries and the short alias in automatic switching', () => {
  const wslEntries = getAccountsPaneSearchEntries({ includeAutomaticSwitching: false })
  const entries = getAccountsPaneSearchEntries({ includeAutomaticSwitching: true }).filter(
    (entry) => entry.targetSectionId === 'accounts-automatic-switch'
  )
  for (const query of ['Switch at weekly usage', 'Switch at 5-hour usage', 'threshold']) {
    expect.soft(matchesSettingsSearch(query, wslEntries), query).toBe(false)
    expect.soft(matchesSettingsSearch(query, entries), query).toBe(true)
  }
})

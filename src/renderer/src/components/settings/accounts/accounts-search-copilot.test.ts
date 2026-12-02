import { expect, it } from 'vitest'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { getAccountsCopilotSearchEntries } from './accounts-search'

it('describes Copilot search with the unconfirmed sentence', () => {
  const [entry] = getAccountsCopilotSearchEntries()
  expect(entry?.description).toBe(COPILOT_UNCONFIRMED_TEXT)
  expect(entry?.description).not.toContain('GitHub CLI')
  expect(entry?.description).not.toContain('primary source')
  expect(entry?.description).not.toContain('fallback')
})

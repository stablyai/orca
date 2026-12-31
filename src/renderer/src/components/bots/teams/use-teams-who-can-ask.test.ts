// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { BotTeamsLink } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { useTeamsWhoCanAsk } from './use-teams-who-can-ask'

afterEach(cleanup)

const HARBOR = '11111111-1111-4111-8111-111111111111'
const ORCHARD = '22222222-2222-4222-8222-222222222222'
const company = (companyId: string, domain?: string): BotTeamsLink => ({
  companyId,
  state: 'installed',
  since: 1,
  ...(domain ? { domain } : {})
})

// Alike in the step that gives access, somebody could be let in from the wrong company.
it.each([
  [
    'two of one domain',
    [company(HARBOR, 'harbor.example'), company(ORCHARD, 'harbor.example')],
    [HARBOR, ORCHARD]
  ],
  ['two without a domain', [company(HARBOR), company(ORCHARD)], [HARBOR, ORCHARD]]
])('names %s where access is given', (_, teamsCompanies, names) => {
  const bot = makeTestBot({ teamsCompanies })
  const named = teamsCompanies.map(
    (link) => renderHook(() => useTeamsWhoCanAsk(bot, link)).result.current.workspace
  )
  expect(named).toEqual(names)
})

import { expect, it } from 'vitest'
import { connectorBotListFacts } from './connector-bot-list-facts'

it('says whether the account has Teams, and nothing before its cloud answered', () => {
  const teamsFor = (features: string[] | null) =>
    connectorBotListFacts(
      {
        status: () => 'ok',
        cloudFeatures: () => features && new Set(features),
        needsSignIn: () => false,
        takesThreadReplies: () => false
      },
      null
    ).teams
  expect([['teams'], ['actions'], null].map(teamsFor)).toEqual([true, false, undefined])
})

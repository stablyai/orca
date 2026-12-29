import { expect, it } from 'vitest'
import { connectorBotListFacts } from './connector-bot-list-facts'

it('says that the account has Teams only while its cloud lists it', () => {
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
  expect([['teams'], ['actions'], null].map(teamsFor)).toEqual([true, undefined, undefined])
})

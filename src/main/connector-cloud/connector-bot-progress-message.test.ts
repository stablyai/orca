import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { connectorBots } from './connector-places'

it('tells the cloud of a Slack progress message only when its owner turned it off', () => {
  const bots = [{}, { slackProgress: true }, { slackProgress: false }].map((bot) =>
    makeTestBot(bot)
  )
  expect(connectorBots({ getBots: () => bots }).map((bot) => bot.progressMessage)).toEqual([
    undefined,
    undefined,
    false
  ])
})

import { expect, it } from 'vitest'
import { requireBotBudgetOwner } from './bots-budget-owner'
import { InvalidArgumentError } from '../rpc-argument-errors'

it('only a proven owner window or paired person can change a bot budget', () => {
  expect(() => requireBotBudgetOwner({ caller: { kind: 'desktop' } })).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'owner-phone' },
      callerScope: { kind: 'mobile' }
    })
  ).not.toThrow()
  expect(() => requireBotBudgetOwner({})).toThrow(InvalidArgumentError)
  expect(() => requireBotBudgetOwner({ caller: { kind: 'local-cli' } })).toThrow(
    InvalidArgumentError
  )
  expect(() =>
    requireBotBudgetOwner({ caller: { kind: 'paired-device', deviceId: 'agent', agent: true } })
  ).toThrow(InvalidArgumentError)
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'desktop' },
      plugin: { key: 'plugin', name: 'Plugin' }
    })
  ).toThrow(InvalidArgumentError)
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'teammate' },
      callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'teammate' }
    })
  ).toThrow(InvalidArgumentError)
})

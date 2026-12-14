import { expect, it } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { botAutomationAgent } from '../runtime/integrations/automations/runtime-automation-target'
import { botOnAgent } from './bot-chat-replacement'

const target = {
  botId: 'bot',
  runsIn: 'new',
  resultsTo: 'none',
  agentSetup: { agent: 'openclaw' }
} as const

it('rejects unbound side chats and automation overrides before tab creation or save', () => {
  const bot = makeTestBot({ agent: 'claude' })
  expect(() => botOnAgent(bot, 'openclaw')).toThrow(/separately bound/)
  expect(() => botAutomationAgent(target, bot)).toThrow(/separately bound/)
  expect(() => botOnAgent({ ...bot, agent: 'openclaw' }, undefined)).toThrow(/separately bound/)
  expect(botOnAgent(bot, 'codex').agent).toBe('codex')
})

it('cannot reactivate a dormant identity through a side chat or automation', () => {
  const bot = makeTestBot({ agent: 'claude', gatewayAgent: 'saved' })
  expect(() => botOnAgent(bot, 'openclaw')).toThrow(/separately bound/)
  expect(() => botAutomationAgent(target, bot)).toThrow(/separately bound/)
})

it('uses an active binding for side chats and scheduled conversations', () => {
  const bot = makeTestBot({ agent: 'openclaw', gatewayAgent: 'saved' })
  expect(botOnAgent(bot, 'openclaw')).toMatchObject({ agent: 'openclaw', gatewayAgent: 'saved' })
  expect(botAutomationAgent(target, bot)).toBe('openclaw')
  expect(() => botAutomationAgent({ ...target, runsIn: 'chat' }, bot)).toThrow(/--runs-in new/)
})

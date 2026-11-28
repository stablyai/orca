import { expect, it } from 'vitest'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_SLACK_PRESENTATION_FEATURE } from '../../shared/connectors/slack-answer-presentation'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { createBotMemoryRecord } from './bot-memory-record'
import { localBotHomeFilesystem } from './bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'

it('only offers a structured thread update when the cloud accepts keyed outbox replies', async () => {
  const features = new Set<string>([CONNECTOR_SLACK_PRESENTATION_FEATURE])
  const deps = {
    store: () => ({ getRepos: () => [] }),
    cloudFeatures: () => features,
    bots: {
      endFirstRun: async () => {},
      memory: createBotMemoryRecord(localBotHomeFilesystem)
    },
    chats: NO_BOT_CHAT_JOURNAL,
    work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false }
  }
  const plan = botStructuredSessionWiring(deps).turnContext.plan
  const message: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Show the counts.' }],
    connectorDelivery: {
      account: 'account',
      deliveryId: 'delivery',
      conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' }
    }
  }
  const guidance = async () => (await plan('bot-chat', message, undefined, 'send'))?.text
  const mixed = await guidance()
  expect(mixed).toContain('--prepare-final')
  expect(mixed).not.toContain('omit --prepare-final')

  features.add(CONNECTOR_REPLIES_OUTBOX_FEATURE)
  expect(await guidance()).toContain('omit --prepare-final')
  features.delete(CONNECTOR_SLACK_PRESENTATION_FEATURE)
  expect(await guidance()).toBeUndefined()
})

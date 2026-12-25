import { expect, it } from 'vitest'
import { webhookRuleId } from '../../../../../../shared/connector-webhook-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatSavedAutomationDrawsWebhookCard } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { createNativeChatMessageListProjection } from './native-chat-message-list-projection'

const saved = (id: string, sequence: number): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: sequence,
  journalPosition: { sequence, index: 0 },
  blocks: [],
  automationSaved: {
    change: 'updated',
    automation: {
      id: 'hooked',
      name: 'Failed payment follow-up',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null,
      on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }]
    }
  }
})

const cards = (rows: readonly NativeChatMessage[]): string[] =>
  rows
    .filter((row) => nativeChatSavedAutomationDrawsWebhookCard(row.automationSaved))
    .map((row) => row.id)

it('closes the earlier card when a newer one for its hook arrives live', () => {
  const project = createNativeChatMessageListProjection()
  const created = saved('created', 2)
  expect(cards(project([created]).conversation)).toEqual(['created'])
  expect(cards(project([created, saved('edit', 3)]).conversation)).toEqual(['edit'])
})

it('keeps the newest card when older history loads above', () => {
  const project = createNativeChatMessageListProjection()
  const edit = saved('edit', 3)
  expect(cards(project([edit]).conversation)).toEqual(['edit'])
  expect(cards(project([saved('created', 2), edit]).conversation)).toEqual(['edit'])
})

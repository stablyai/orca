import { expect, it } from 'vitest'
import { webhookRuleId } from '../../../../../../shared/connector-webhook-contract'
import type { BotAutomationFacts } from '../../../../../../shared/bots/bot-automation-rows'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  estimateNativeChatRowHeight,
  NATIVE_CHAT_ONE_LINE_ROW_PX,
  nativeChatRowContentMetrics
} from './native-chat-row-height-estimate'

const AUTOMATION: BotAutomationFacts = {
  id: 'a',
  name: 'Failed payment follow-up',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 0,
  dtstart: 0,
  rrule: '',
  workspaceId: null
}
const HOOKED: BotAutomationFacts = {
  ...AUTOMATION,
  on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }]
}

const NO_CHROME = { hasReceipt: false, hasStatus: false, hasTurnDiff: false }

const heightOf = (automation: BotAutomationFacts, webhookSuperseded?: true): number => {
  const saved: NativeChatMessage = {
    id: automation.id,
    role: 'system',
    source: 'transcript',
    timestamp: 1,
    blocks: [],
    automationSaved: { change: 'created', automation, webhookSuperseded }
  }
  return estimateNativeChatRowHeight(nativeChatRowContentMetrics(saved), NO_CHROME)
}

it('estimates a saved webhook automation as its setup card, not as a one-line row', () => {
  expect(heightOf(HOOKED)).toBeGreaterThan(NATIVE_CHAT_ONE_LINE_ROW_PX)
  // The closed card measured 113.3px in the app (one-line name, row gap left out).
  expect(Math.abs(heightOf(HOOKED) - 113.3)).toBeLessThan(8)
  // Without a webhook, and as a wait a hook can end, the saved row stays one line.
  expect(heightOf(AUTOMATION)).toBe(NATIVE_CHAT_ONE_LINE_ROW_PX)
  expect(heightOf({ ...HOOKED, once: {} })).toBe(NATIVE_CHAT_ONE_LINE_ROW_PX)
  // A card a newer one replaced draws as one line.
  expect(heightOf(HOOKED, true)).toBe(NATIVE_CHAT_ONE_LINE_ROW_PX)
})

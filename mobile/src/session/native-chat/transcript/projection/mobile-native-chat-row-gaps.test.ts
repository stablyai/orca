import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { BotAutomationFacts } from '../../../../../../src/shared/bots/bot-automation-rows'
import { webhookRuleId } from '../../../../../../src/shared/connector-webhook-contract'
import {
  MOBILE_NATIVE_CHAT_GAP,
  mobileNativeChatContentEdges,
  mobileNativeChatRowGaps,
  type MobileNativeChatRowShape
} from './mobile-native-chat-row-gaps'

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

const saved = (id: string, automation: BotAutomationFacts): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: { change: 'created', automation }
})

const shape = (message: NativeChatMessage): MobileNativeChatRowShape => ({
  message,
  hidden: false,
  bar: undefined,
  diff: false,
  receipt: false,
  workRun: undefined,
  actions: false,
  liveReasoning: false
})

describe('mobile saved automation row edges', () => {
  it('draws a saved webhook automation as a card, apart from the one-line rows around it', () => {
    const card = saved('hook', HOOKED)
    expect(mobileNativeChatContentEdges(shape(card))).toEqual({ top: 'card', bottom: 'card' })
    const rows = [saved('w1', { ...AUTOMATION, once: {} }), card, saved('w2', AUTOMATION)]
    const gaps = mobileNativeChatRowGaps(
      rows.length,
      (index) => shape(rows[index]!),
      () => false
    )
    expect(gaps.above.get(1)).toBe(MOBILE_NATIVE_CHAT_GAP.inTurn)
    expect(gaps.above.get(2)).toBe(MOBILE_NATIVE_CHAT_GAP.inTurn)
  })

  it('keeps a saved automation without a webhook, and a wait a hook can end, one-line rows', () => {
    const rows = [saved('plain', AUTOMATION), saved('wait', { ...HOOKED, once: {} })]
    for (const row of rows) {
      expect(mobileNativeChatContentEdges(shape(row))).toEqual({ top: 'line', bottom: 'line' })
    }
    const gaps = mobileNativeChatRowGaps(
      rows.length,
      (index) => shape(rows[index]!),
      () => false
    )
    expect(gaps.above.has(1)).toBe(false)
  })
})

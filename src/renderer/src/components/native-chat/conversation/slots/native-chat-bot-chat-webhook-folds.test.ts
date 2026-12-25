import { expect, it } from 'vitest'
import { webhookRuleId } from '../../../../../../shared/connector-webhook-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { foldAutomationRunCards } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'

const run = (id: string): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: id }],
  automationRun: {
    runId: id,
    automation: {
      id,
      name: id,
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: null
    },
    trigger: 'scheduled',
    instructionsLength: 0
  }
})

const savedWebhook = (id: string, hookId: string): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: {
    change: 'created',
    automation: {
      id,
      name: id,
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      on: [{ id: webhookRuleId(hookId), source: 'webhook', event: 'call' }],
      workspaceId: null
    }
  }
})

function drawnRows(messages: NativeChatMessage[]): string[] {
  const slots = buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map((message) => message.id),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    workers: [],
    botAnswers: true,
    botChat: true
  })
  const rows = slots.flatMap((slot) =>
    slot.kind === 'message' && slot.drawsMessage
      ? [(slot.updates ?? [slot.message]).map((message) => message.id).join(',')]
      : []
  )
  return rows
}

it('leaves each webhook setup card on its own row between folded updates', () => {
  const messages = [
    run('a'),
    run('b'),
    savedWebhook('hook-a', 'wh_CreatedCreatedCr'),
    savedWebhook('hook-b', 'wh_PendingPendingPe'),
    run('c'),
    run('d')
  ]
  expect(drawnRows(messages)).toEqual(['a,b', 'hook-a', 'hook-b', 'c,d'])
})

it('folds the replaced cards of one hook into an update group', () => {
  const edits = ['created', 'edit1', 'edit2'].map((id) => savedWebhook(id, 'wh_CreatedCreatedCr'))
  expect(drawnRows(foldAutomationRunCards(edits))).toEqual(['created,edit1', 'edit2'])
})

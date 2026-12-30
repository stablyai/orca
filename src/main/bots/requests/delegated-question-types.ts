// Shared host-authored types for delegated task questions routed back up a bot delegation chain
// before escalating once to Needs you.
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'

export const MAX_DELEGATION_HOPS = 8

export const DELEGATED_QUESTION_STATUSES = [
  'routing',
  'answered_by_bot',
  'escalated_needs_you',
  'answered_by_owner',
  'canceled'
] as const

export type DelegatedQuestionStatus = (typeof DELEGATED_QUESTION_STATUSES)[number]

export const DELEGATED_QUESTION_ESCALATION_REASONS = [
  'chain_exhausted',
  'bot_escalated',
  'needs_human',
  'delegator_unavailable',
  'unanswered',
  'cycle_detected',
  'hop_limit'
] as const

export type DelegatedQuestionEscalationReason =
  (typeof DELEGATED_QUESTION_ESCALATION_REASONS)[number]

export type DelegatedQuestionHopNote = {
  botId: string
  botName: string
  action: 'forwarded' | 'escalated' | 'unavailable' | 'unanswered'
  note?: string
}

/** Host-authored summary embedded on a routed `bot_requests` (`purpose = 'question'`) record. */
export type BotRequestDelegatedQuestion = {
  id: string
  originItemUid: string
  originItemNumber: number
  originItemTitle: string
  originBotId: string
  originBotName: string
  goal: string
  blocker: string
  ask?: BotItemAsk
  hopCount: number
  hopNotes: DelegatedQuestionHopNote[]
  canForwardUp: boolean
  upstreamBotName?: string
}

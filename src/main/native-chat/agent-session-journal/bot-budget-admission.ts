import { unmeteredBotBudgetStatus } from './bot-budget-unmetered-admission'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalBotUsageOwner } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  BotBudgetSourceEvidence,
  BotDailyBudgetStatus
} from '../../../shared/bots/bot-daily-budget'
import {
  AgentSessionRefusalError,
  refuse
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readBotBudgetStatus } from './bot-budget-policy'
import { priceBotBudgetTokens } from './bot-budget-event-pricing'

export function botBudgetAdmissionRefusal(
  status: BotDailyBudgetStatus
): AgentSessionRefusalError | null {
  if (status.reason === 'disabled' || status.reason === 'available') {
    return null
  }
  const exhausted = status.reason === 'budget_exhausted'
  return new AgentSessionRefusalError(
    refuse(
      'agent_session_operation_invalid',
      {
        reason: exhausted ? 'botBudgetExhausted' : 'botBudgetAccountingUnavailable'
      },
      exhausted
        ? `budget_exhausted: bot ${status.botId}; next reset ${status.resetsAt === null ? 'unknown' : new Date(status.resetsAt).toISOString()}`
        : `accounting_unavailable: bot ${status.botId}; coverage begins ${new Date(status.coverageStartedAt).toISOString()}; check budget coverage before retrying`
    )
  )
}

export function requireBotBudgetAdmission(
  db: Database.Database,
  input: {
    owner: AgentJournalBotUsageOwner | null | undefined
    now: number
    provider: string
    model: string | null
    excludingAdmission?: string
    sessionId?: string
  }
): void {
  const unmetered = unmeteredBotBudgetStatus(db, input.sessionId, input.owner, input.now)
  const unmeteredRefusal = unmetered && botBudgetAdmissionRefusal(unmetered)
  if (unmeteredRefusal) {
    throw unmeteredRefusal
  }
  if (input.owner?.kind !== 'bot') {
    return
  }
  let status = readBotBudgetStatus(db, input.owner.botId, input.now, input.excludingAdmission)
  if (status.reason === 'disabled') {
    return
  }
  const supported =
    (input.provider === 'claude' || input.provider === 'codex') &&
    priceBotBudgetTokens(input.provider, input.model, {
      input: 0,
      cachedInput: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      output: 0
    }) !== null
  if (!supported) {
    status = { ...status, reason: 'accounting_unavailable' }
  }
  const refusal = botBudgetAdmissionRefusal(status)
  if (refusal) {
    throw refusal
  }
}

export function isBotBudgetAdmissionRefusal(error: unknown): error is AgentSessionRefusalError {
  return (
    error instanceof AgentSessionRefusalError &&
    error.refusal.code === 'agent_session_operation_invalid' &&
    (error.refusal.details?.reason === 'botBudgetExhausted' ||
      error.refusal.details?.reason === 'botBudgetAccountingUnavailable')
  )
}

export function botBudgetSubmissionStatus(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clientMessageId: string,
  now: number,
  source?: BotBudgetSourceEvidence | null,
  owner?: AgentJournalBotUsageOwner | null
): BotDailyBudgetStatus | null {
  const unmetered = unmeteredBotBudgetStatus(db, target.sessionId, owner, now)
  if (unmetered) {
    return unmetered
  }
  const charged = db
    .prepare(`SELECT id,bot_id,provider,model FROM bot_budget_admissions
    WHERE session_id=? AND epoch=? AND input_item_id=? ORDER BY sequence DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, agentJournalSubmissionKey(clientMessageId))
  const botId = charged ? String(charged.bot_id) : owner?.kind === 'bot' ? owner.botId : null
  if (!botId) {
    return null
  }
  const status = readBotBudgetStatus(db, botId, now, charged ? String(charged.id) : undefined)
  if (status.reason === 'disabled') {
    return status
  }
  const provider = charged?.provider
  const model = charged?.model == null ? null : String(charged.model)
  const supported =
    (provider === 'claude' || provider === 'codex') &&
    priceBotBudgetTokens(provider, model, {
      input: 0,
      cachedInput: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
      output: 0
    }) !== null
  if (!supported || source === null) {
    return { ...status, reason: 'accounting_unavailable' }
  }
  if (source === undefined) {
    return status
  }
  if (source.provider !== provider || !source.sourceId || source.sourceId.length > 512) {
    return { ...status, reason: 'accounting_unavailable' }
  }
  const baseline = db
    .prepare(`SELECT bot_id FROM bot_budget_checkpoints WHERE provider=? AND source_id=?
    UNION ALL SELECT bot_id FROM bot_budget_sources WHERE provider=? AND source_id=? LIMIT 1`)
    .get(source.provider, source.sourceId, source.provider, source.sourceId)
  const qualified = baseline ? baseline.bot_id === botId : source.startsAtZero === true
  return qualified ? status : { ...status, reason: 'accounting_unavailable' }
}

export function checkBotBudgetDispatch(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  input: { state: string; clientMessageId: string },
  attempt: { submission: Pick<AgentJournalSubmission, 'botUsageOwner'> } | null | undefined,
  now: number
): void {
  const owner = attempt?.submission.botUsageOwner
  if (input.state !== 'pending' || !owner || owner.kind === 'none') {
    return
  }
  const status = botBudgetSubmissionStatus(db, target, input.clientMessageId, now, undefined, owner)
  const refusal = status && botBudgetAdmissionRefusal(status)
  if (refusal) {
    throw refusal
  }
}

import { queuedHandOffOutcome } from './projection/journal-dispatch-settlement'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalBotUsageOwner } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { journalCanonicalItemId } from './journal-sql-item-reads'

export type BotBudgetAdmission = {
  id: string
  botId: string
  provider: string
  model: string | null
}

export function recordBotBudgetAdmission(
  db: Database.Database,
  input: {
    sessionId: string
    epoch: string
    sequence: number
    fence: number
    messageId: string
    now: number
    owner: AgentJournalBotUsageOwner | null | undefined
    provider: string
    model: string | null
  }
): void {
  if (input.owner?.kind !== 'bot') {
    return
  }
  db.prepare('INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) VALUES(?,?)').run(
    input.owner.botId,
    input.sessionId
  )
  db.prepare(`INSERT INTO bot_budget_admissions
    (id,bot_id,session_id,epoch,input_item_id,sequence,fence,admitted_at,provider,model,unavailable)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
    JSON.stringify([input.sessionId, input.epoch, input.sequence]),
    input.owner.botId,
    input.sessionId,
    input.epoch,
    agentJournalSubmissionKey(input.messageId),
    input.sequence,
    input.fence,
    input.now,
    input.provider,
    input.model,
    Number(input.provider !== 'claude' && input.provider !== 'codex')
  )
}

export function botBudgetTurnAdmission(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  turnItemId: string
): BotBudgetAdmission | null {
  const turn = db
    .prepare(`SELECT opener_item_id,sequence FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND root=1`)
    .get(target.sessionId, target.epoch, turnItemId)
  if (!turn?.opener_item_id) {
    return null
  }
  const opener = journalCanonicalItemId(db, [target.sessionId, target.epoch])(
    String(turn.opener_item_id)
  )
  const row = db
    .prepare(`SELECT id,bot_id,provider,model FROM bot_budget_admissions
    WHERE session_id=? AND epoch=? AND input_item_id=? AND sequence<=?
    ORDER BY sequence DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, opener, Number(turn.sequence))
  return row
    ? {
        id: String(row.id),
        botId: String(row.bot_id),
        provider: String(row.provider),
        model: row.model == null ? null : String(row.model)
      }
    : null
}

export function settleBotBudgetTurn(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  item: AgentJournalRenderItem
): void {
  const turn = readAgentJournalTurn(item.body)
  if (!turn || turn.state === 'running' || item.agentId || !turn.completedAt) {
    return
  }
  const admission = botBudgetTurnAdmission(db, target, item.itemId)
  if (admission) {
    db.prepare(
      'UPDATE bot_budget_admissions SET completed_at=COALESCE(completed_at,?) WHERE id=? AND metering_complete=1'
    ).run(turn.completedAt, admission.id)
  }
}

export function settleBotBudgetUnstartedAdmission(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  messageId: string,
  now: number,
  neverReachedAgent: boolean
): void {
  db.prepare(`UPDATE bot_budget_admissions SET completed_at=COALESCE(completed_at,?),
    metering_complete=MAX(metering_complete,?),unavailable=MAX(unavailable,?)
    WHERE session_id=? AND epoch=? AND input_item_id=? AND NOT EXISTS(
      SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND root=1 AND opener_item_id=bot_budget_admissions.input_item_id
    )`).run(
    now,
    Number(neverReachedAgent),
    Number(!neverReachedAgent),
    target.sessionId,
    target.epoch,
    agentJournalSubmissionKey(messageId),
    target.sessionId,
    target.epoch
  )
}

export function settleBotBudgetGoneAdmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  fence: number,
  now: number
): void {
  db.prepare(`UPDATE bot_budget_admissions SET completed_at=?,unavailable=1
    WHERE session_id=? AND epoch=? AND fence<=? AND completed_at IS NULL`).run(
    now,
    target.sessionId,
    target.epoch,
    fence
  )
}

export function settleBotBudgetRejectedAdmission(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  submission: AgentJournalSubmission,
  now: number
): void {
  if (submission.dispatchState === 'rejected' && queuedHandOffOutcome(submission) !== 'inDoubt') {
    settleBotBudgetUnstartedAdmission(
      db,
      target,
      submission.clientMessageId,
      now,
      readAgentSessionFailureFact(submission.rejection)?.neverReachedAgent === true
    )
  }
}

export function beginBotBudgetHandover(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  messageId: string,
  sequence: number,
  fence: number,
  now: number
): void {
  const previous = db
    .prepare(`SELECT * FROM bot_budget_admissions
    WHERE session_id=? AND epoch=? AND input_item_id=? ORDER BY sequence DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, agentJournalSubmissionKey(messageId))
  if (!previous || previous.completed_at === null) {
    return
  }
  db.prepare(`INSERT INTO bot_budget_admissions(id,bot_id,session_id,epoch,input_item_id,sequence,fence,admitted_at,provider,model)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    JSON.stringify([target.sessionId, target.epoch, sequence]),
    previous.bot_id,
    target.sessionId,
    target.epoch,
    previous.input_item_id,
    sequence,
    fence,
    now,
    previous.provider,
    previous.model
  )
}

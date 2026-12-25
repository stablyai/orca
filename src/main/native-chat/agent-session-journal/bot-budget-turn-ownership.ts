import { queuedHandOffOutcome } from './projection/journal-dispatch-settlement'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalBotUsageOwner } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { journalCanonicalItemId } from './history/journal-sql-item-reads'
import { recordUnmeteredBotBudgetSubmission } from './bot-budget-unmetered-admission'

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
    -1,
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
  settleBotBudgetTurnCoverage(db, target, item.itemId, turn.completedAt)
}

export function settleBotBudgetAcceptedSteer(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  submission: Pick<AgentJournalSubmission, 'dispatchState' | 'answeredInTurn'>
): void {
  const answered = submission.answeredInTurn
  if (submission.dispatchState !== 'accepted' || answered?.via !== 'steer') {
    return
  }
  const row = db
    .prepare(
      'SELECT turn_completed_at FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND root=1'
    )
    .get(target.sessionId, target.epoch, answered.turnItemId)
  if (row?.turn_completed_at !== null && row?.turn_completed_at !== undefined) {
    settleBotBudgetTurnCoverage(db, target, answered.turnItemId, Number(row.turn_completed_at))
  }
}

function settleBotBudgetTurnCoverage(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  turnItemId: string,
  completedAt: number
): void {
  const settled = db
    .prepare(`UPDATE bot_budget_admissions SET completed_at=COALESCE(completed_at,?)
      WHERE id=(SELECT admission.id FROM bot_budget_admissions admission
        JOIN journal_items turn ON turn.session_id=admission.session_id AND turn.epoch=admission.epoch
        LEFT JOIN journal_item_aliases alias ON alias.session_id=turn.session_id AND alias.epoch=turn.epoch
          AND alias.provider_item_id=turn.opener_item_id
        WHERE admission.session_id=? AND admission.epoch=? AND turn.item_id=? AND turn.root=1
          AND turn.opener_item_id IS NOT NULL
          AND admission.input_item_id=COALESCE(alias.item_id,turn.opener_item_id)
          AND admission.sequence<=turn.sequence ORDER BY admission.sequence DESC LIMIT 1)
        AND metering_complete=1 RETURNING id,bot_id`)
    .get(completedAt, target.sessionId, target.epoch, turnItemId)
  const admission = settled ? { id: String(settled.id), botId: String(settled.bot_id) } : null
  if (admission) {
    db.prepare(`UPDATE bot_budget_admissions SET completed_at=COALESCE(completed_at,?),metering_complete=1,
      unavailable=MAX(unavailable,(SELECT unavailable FROM bot_budget_admissions WHERE id=?))
      WHERE session_id=? AND epoch=? AND bot_id=? AND admitted_at<=? AND EXISTS(
        SELECT 1 FROM journal_submission_attempts steer WHERE steer.session_id=bot_budget_admissions.session_id
          AND steer.epoch=bot_budget_admissions.epoch AND steer.item_id=bot_budget_admissions.input_item_id
          AND steer.current=1 AND steer.dispatch_state='accepted' AND steer.steer_turn_item_id=?
          AND steer.accepted_sequence>=bot_budget_admissions.sequence
          AND NOT EXISTS(SELECT 1 FROM bot_budget_admissions newer WHERE newer.session_id=bot_budget_admissions.session_id
            AND newer.epoch=bot_budget_admissions.epoch AND newer.input_item_id=bot_budget_admissions.input_item_id
            AND newer.sequence>bot_budget_admissions.sequence AND newer.sequence<=steer.accepted_sequence)
      ) AND EXISTS(SELECT 1 FROM bot_budget_admissions opener WHERE opener.id=? AND opener.metering_complete=1)`).run(
      completedAt,
      admission.id,
      target.sessionId,
      target.epoch,
      admission.botId,
      completedAt,
      turnItemId,
      admission.id
    )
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
    metering_complete=MAX(metering_complete,?),unavailable=CASE WHEN ? THEN 0 ELSE 1 END
    WHERE session_id=? AND epoch=? AND input_item_id=? AND sequence=(SELECT MAX(latest.sequence) FROM bot_budget_admissions latest
      WHERE latest.session_id=bot_budget_admissions.session_id AND latest.epoch=bot_budget_admissions.epoch
        AND latest.input_item_id=bot_budget_admissions.input_item_id) AND NOT EXISTS(
      SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND root=1 AND opener_item_id=bot_budget_admissions.input_item_id
    )`).run(
    now,
    Number(neverReachedAgent),
    Number(neverReachedAgent),
    target.sessionId,
    target.epoch,
    agentJournalSubmissionKey(messageId),
    target.sessionId,
    target.epoch
  )
}

export function settleBotBudgetGoneAdmissions(
  db: Database.Database,
  target: { sessionId: string; epoch?: string },
  fence: number,
  now: number
): void {
  db.prepare(`UPDATE bot_budget_admissions SET completed_at=?,unavailable=1
    WHERE session_id=? AND (? IS NULL OR epoch=?) AND fence=? AND completed_at IS NULL`).run(
    now,
    target.sessionId,
    target.epoch ?? null,
    target.epoch ?? null,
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
  input: { clientMessageId: string; fence: number },
  sequence: number,
  now: number,
  prior?: {
    handover: { fence: number } | null
    submission: Pick<AgentJournalSubmission, 'botUsageOwner'>
  }
): void {
  const { clientMessageId: messageId, fence } = input
  recordUnmeteredBotBudgetSubmission(
    db,
    target.sessionId,
    prior?.submission.botUsageOwner,
    now,
    fence
  )
  const previous = db
    .prepare(`SELECT * FROM bot_budget_admissions
    WHERE session_id=? AND epoch=? AND input_item_id=? ORDER BY sequence DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, agentJournalSubmissionKey(messageId))
  if (!previous) {
    return
  }
  if (previous.completed_at === null) {
    const executionFence = prior?.handover?.fence
    db.prepare('UPDATE bot_budget_admissions SET fence=? WHERE id=?').run(
      executionFence ?? fence,
      String(previous.id)
    )
    if (executionFence === undefined || executionFence === fence) {
      return
    }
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

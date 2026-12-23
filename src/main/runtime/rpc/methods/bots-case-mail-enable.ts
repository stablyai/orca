import { OrchestrationError } from '../../orchestration/orchestration-error'
import { defineMethod } from '../core'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { isCaseMailHome } from './orchestration/messaging/case-mail-home'

export const BOT_CASE_MAIL_STATUS_METHOD = defineMethod({
  name: 'bots.caseMail.status',
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: (_params, { runtime }) => ({ enabled: runtime.getOrchestrationDb().isCaseMailStrict() })
})

export const BOT_CASE_MAIL_ENABLE_METHOD = defineMethod({
  name: 'bots.caseMail.enable',
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: (_params, context) => {
    if (!isPersonRpcCaller(context)) {
      throw new OrchestrationError(
        'owner_required',
        'Only the owner can enable case mail in Settings → Bots.'
      )
    }
    const { runtime } = context
    const db = runtime.getOrchestrationDb()
    if (db.isCaseMailStrict()) {
      return { enabled: true }
    }
    const legacyRows = db.db
      .prepare(`
      SELECT m.id, m.from_handle, m.to_handle
      FROM bot_requests r
      JOIN messages m ON m.id = r.message_id
      LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
      WHERE (r.from_bot_id IS NOT NULL OR json_type(r.record, '$.fromPairedComputer') IS NOT NULL)
        AND r.purpose IN ('question', 'handoff')
        AND (m.read = 0 OR o.outcome IS NULL
          OR (r.purpose = 'handoff' AND o.outcome IN ('answered', 'posted') AND o.ended_at IS NULL))
      UNION
      SELECT m.id, m.from_handle, m.to_handle
      FROM messages m
      JOIN messages parent ON parent.id = m.reply_to
      JOIN bot_requests r ON r.message_id = parent.id
      WHERE m.read = 0 AND (r.from_bot_id IS NOT NULL
        OR json_type(r.record, '$.fromPairedComputer') IS NOT NULL)
      UNION
      SELECT message_id, asker, asker
      FROM peer_questions_out
      WHERE awaiting = 1
    `)
      .all()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both SELECTs project the same three non-null TEXT columns from messages.
    const legacy = legacyRows as { id: string; from_handle: string; to_handle: string }[]
    const blockers = legacy.filter(
      ({ from_handle, to_handle }) =>
        isCaseMailHome(runtime, from_handle, db) || isCaseMailHome(runtime, to_handle, db)
    )
    if (blockers.length) {
      const messageIds = blockers.map(({ id }) => id)
      throw new OrchestrationError(
        'bot_case_mail_migration_blocked',
        `Case mail is still off. Drain or reconcile ${messageIds.length} existing Home-bound message(s), then enable it again. No mail was moved: ${messageIds.slice(0, 6).join(', ')}.`,
        { effectsApplied: false, messageIds }
      )
    }
    db.enableCaseMailStrict()
    return { enabled: true }
  }
})

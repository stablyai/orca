import { BotQuotaWaitParams } from '../../../../../shared/rpc-contract/orchestration/bot-quota-wait-params'
import { actsForOwner } from '../../../../../shared/bots/bot-acts-for'
import { botOfAddress } from '../../../../../shared/bot-roster'

import {
  QUOTA_WAIT_DURATION_MS,
  quotaWait,
  registerQuotaWait
} from '../../../orchestration/db/bot-requests/bot-quota-waits'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import {
  readBotQuotaSample,
  usesGeminiQuota,
  botCanTakeQuotaHandoff
} from '../../../../bots/bot-quota-reading'
import { readActingSender } from './messaging/bot-recipient'
import { sendToBot } from './messaging/bot-request-send'
import { defineOrchestrationMethod } from './access/orchestration-method-access'

export const BOT_QUOTA_WAIT_METHOD = defineOrchestrationMethod({
  name: 'orchestration.botQuotaWait',
  access: { kind: 'localOnly', targets: {} },
  permission: 'workspace',
  share: 'not-shared',
  params: BotQuotaWaitParams,
  handler: async (params, context) => {
    const { runtime } = context
    const caller = sessionCallerOf(context.orchestrationCaller)
    if (!caller || context.pairedDeviceId) {
      throw new Error('Run quota-wait in the original local coordinator chat.')
    }
    runtime.bots.assertEnabled()
    const db = runtime.getOrchestrationDb()
    const acting = await readActingSender(runtime, db, caller.sessionId, { sender: caller }, null)
    if (!acting || !actsForOwner(acting.turn.askers)) {
      throw new Error('Only a chat acting for the owner can watch another bot.')
    }
    const waiting = 'resume' in params ? quotaWait(db, caller.address, params.resume) : undefined
    if ('resume' in params && !waiting) {
      throw new Error('No such wait from this chat.')
    }
    const bots = runtime.bots.list()
    const bot =
      'bot' in params
        ? botOfAddress(bots, params.bot)
        : bots.find((entry) => entry.id === waiting?.bot)
    if (!bot || !(await usesGeminiQuota(runtime, bot))) {
      throw new Error(
        'Choose a local Antigravity bot using a known Gemini model on the current login.'
      )
    }
    if (waiting?.phase === 'sent') {
      return { id: waiting.id, state: 'sent' }
    }
    const sample = await readBotQuotaSample(runtime).catch(() => null)
    if (!sample) {
      return {
        state: 'retryable',
        reason: 'A fresh five-hour quota reading for the current login could not be verified.'
      }
    }
    if ('prompt' in params) {
      const saved = registerQuotaWait(db, caller.address, bot.id, params.prompt, sample, Date.now())
      if (saved.account !== sample.account) {
        return {
          id: saved.id,
          state: 'retryable',
          reason: 'This chat already has that wait bound to a different login.'
        }
      }
      return { id: saved.id, state: saved.phase }
    }
    if (
      !waiting ||
      waiting.phase !== 'ready' ||
      sample.account !== waiting.account ||
      !sample.available ||
      sample.at < waiting.seen
    ) {
      return {
        state: 'retryable',
        reason: 'This wait has no confirmed recovery for the target now.'
      }
    }
    // Existing waits lack a sequence marker and keep their timestamp allowance.
    const since = waiting.expires - QUOTA_WAIT_DURATION_MS - 1000
    // recorded_at belongs to the first outcome, so a late answer is dated by its reply.
    const priorHandoff = db.db
      .prepare(`SELECT m.id FROM bot_requests r JOIN messages m ON m.id=r.message_id
      LEFT JOIN bot_request_outcomes o ON o.message_id=m.id
      LEFT JOIN messages a ON o.outcome='answered' AND a.sequence=(
        SELECT reply.sequence FROM messages reply
        WHERE reply.thread_id=COALESCE(m.thread_id,m.id) AND reply.reply_to=m.id
          AND CASE WHEN json_valid(reply.payload) THEN
            json_extract(reply.payload,'$.requestId')=m.id
            AND json_type(reply.payload,'$.botAnswer')='object' END
        ORDER BY reply.sequence LIMIT 1)
      WHERE r.to_bot_id=? AND m.from_handle=? AND m.body=? AND r.purpose='handoff'
        AND (o.outcome IS NULL
          OR (o.outcome='unanswered' AND COALESCE(m.sequence > ?, unixepoch(m.created_at)*1000 >= ?))
          OR (o.outcome IN ('answered','posted')
            AND COALESCE(a.sequence > ?, unixepoch(COALESCE(a.created_at,o.recorded_at))*1000 >= ?)))`)
    const markSent = db.db.prepare(
      "UPDATE bot_quota_waits SET phase='sent' WHERE id=? AND phase='ready'"
    )
    const finishPriorHandoff = () => {
      const prior = priorHandoff.get(
        bot.id,
        caller.address,
        waiting.prompt,
        waiting.registered_after_sequence,
        since,
        waiting.registered_after_sequence,
        since
      )
      if (typeof prior?.id === 'string') {
        markSent.run(waiting.id)
        return prior.id
      }
      return undefined
    }
    if (finishPriorHandoff()) {
      return { id: waiting.id, state: 'already-handed-off' }
    }
    if (!(await botCanTakeQuotaHandoff(runtime, bot))) {
      return {
        state: 'retryable',
        reason:
          'The target chat is running or already scheduled to continue. Resume this wait after it settles.'
      }
    }
    let alreadyHandedOff = false
    const sent = await sendToBot(context, {
      sender: caller,
      from: caller.address,
      to: `bot:${bot.id}`,
      routing: { run: undefined },
      params: {
        type: 'handoff',
        subject: 'Continue pending work after Gemini quota recovery',
        body: waiting.prompt
      },
      beforeAdmission: () => {
        const prior = finishPriorHandoff()
        alreadyHandedOff = prior !== undefined
        return prior
      },
      onAdmitted: () => {
        const claim = markSent.run(waiting.id)
        if (!claim.changes) {
          throw new Error('This wait already handed off its work.')
        }
      }
    })
    if (alreadyHandedOff) {
      return { id: waiting.id, state: 'already-handed-off' }
    }
    if (!sent) {
      throw new Error('The target bot could not take this handoff.')
    }
    return {
      id: waiting.id,
      state: quotaWait(db, caller.address, waiting.id)?.phase,
      receipt: sent.receipt
    }
  }
})

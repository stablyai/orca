// Agent, outbox, and lifecycle step handlers for the Telegram conformance driver.
import { vi } from 'vitest'
import type { ConnectorPrompt } from '../../../../shared/connectors/connector-cloud-contract'
import { telegramReplyAccount } from '../../../telegram/telegram-bridge'
import { queueLocalReply } from '../../local-connector-replies'
import { runPostToOwnerStep } from './post-to-owner-step'
import type { ScenarioStep } from './contract'
import {
  runTelegramBotReplyFiles,
  runTelegramInboundMessage,
  runTelegramPromptAction,
  runTelegramStopAction,
  TG_BOT_ID,
  TG_GROUP_CHAT_ID,
  type TelegramStepContext
} from './telegram-driver-inbound'

export {
  TG_ACTOR_IDS,
  TG_BOT_ID,
  TG_BOT_USERNAME,
  type TelegramStepContext
} from './telegram-driver-inbound'

export async function runTelegramStep(ctx: TelegramStepContext, step: ScenarioStep): Promise<void> {
  const resolveExternalId = (conv: string): string => {
    const existing = ctx.conversations.get(conv)
    if (existing) {
      return existing
    }
    if (conv.startsWith('group_')) {
      const rootMsgId = ctx.threads.get(conv.slice('group_'.length))
      if (rootMsgId !== undefined) {
        return `telegram:${TG_BOT_ID}:${TG_GROUP_CHAT_ID}:chain:${rootMsgId}`
      }
    }
    throw new Error(`Unknown Telegram conversation "${conv}"`)
  }

  switch (step.kind) {
    case 'inbound_message':
      await runTelegramInboundMessage(ctx, step)
      break
    case 'inbound_prompt_action':
      await runTelegramPromptAction(ctx, step)
      break
    case 'inbound_typed_prompt_reply':
      break
    case 'agent_bot_reply_files':
      await runTelegramBotReplyFiles(ctx, step, resolveExternalId(step.conversation))
      break
    case 'release_download':
      if (step.expectFastText) {
        await vi
          .waitFor(
            () => {
              if (!ctx.seamCtrl.messages.some((m) => m.text.includes(step.expectFastText!))) {
                throw new Error('waiting for fast message before release')
              }
            },
            { timeout: 250, interval: 10 }
          )
          .catch(() => undefined)
      }
      ctx.textsBeforeRelease.set(
        step.messageId,
        ctx.seamCtrl.messages.map((m) => m.text)
      )
      ctx.slowGates.get(step.messageId)?.resolve()
      break
    case 'advance_clock':
      ctx.advanceNow(step.ms)
      break
    case 'set_bot_paused':
      ctx.setBot({ ...ctx.getBot(), paused: step.paused })
      break
    case 'agent_turn_started': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.setTurnRunning(externalId, step.turnId)
      ctx.seamCtrl.emit({
        kind: 'turn-started',
        conversation: { source: 'telegram', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:tg_${ctx.runId}`,
        at: step.turnId
      })
      break
    }
    case 'agent_activity': {
      const externalId = resolveExternalId(step.conversation)
      const prevEdits = ctx.fake.recordedCalls.filter((c) => c.method === 'editMessageText').length
      ctx.seamCtrl.emit({
        kind: 'activity',
        conversation: { source: 'telegram', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:tg_${ctx.runId}`,
        turnId: 1,
        text: step.text
      })
      await vi
        .waitFor(
          () => {
            const edits = ctx.fake.recordedCalls.filter(
              (c) => c.method === 'editMessageText'
            ).length
            if (edits <= prevEdits) {
              throw new Error('waiting for Telegram status edit')
            }
          },
          { timeout: 1_500 }
        )
        .catch(() => undefined)
      break
    }
    case 'agent_prompt': {
      const externalId = resolveExternalId(step.conversation)
      const prompt: ConnectorPrompt =
        step.promptKind === 'approval'
          ? {
              kind: 'approval',
              promptId: step.promptId,
              tool: step.tool ?? 'Bash',
              summary: step.summary,
              options: [...step.options],
              raisedBy: step.raisedBy ?? 'conversation'
            }
          : {
              kind: 'question',
              promptId: step.promptId,
              question: step.summary,
              options: [...step.options],
              raisedBy: step.raisedBy ?? 'conversation'
            }
      ctx.pendingPromptMeta.set(step.promptId, { summary: step.summary, options: step.options })
      ctx.seamCtrl.registerPrompt(externalId, prompt)
      ctx.seamCtrl.emit({
        kind: 'prompt',
        conversation: { source: 'telegram', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:tg_${ctx.runId}`,
        prompt
      })
      await vi.waitFor(() => {
        if (!ctx.sentRecords.some((rec) => rec.promptId === step.promptId)) {
          throw new Error(`waiting for Telegram prompt card ${step.promptId}`)
        }
      })
      break
    }
    case 'agent_prompt_answered_in_orca': {
      const externalId = resolveExternalId(step.conversation)
      const card = ctx.sentRecords.find((rec) => rec.promptId === step.promptId)
      ctx.seamCtrl.markPromptAnsweredInOrca(externalId, step.promptId, step.answeredWith)
      if (card) {
        await vi
          .waitFor(
            () => {
              const edited = ctx.fake.recordedCalls.some(
                (c) =>
                  c.method === 'editMessageText' && Number(c.body.message_id) === card.messageId
              )
              if (!edited) {
                throw new Error('waiting for retired Telegram prompt edit')
              }
            },
            { timeout: 1_500 }
          )
          .catch(() => undefined)
      }
      break
    }
    case 'agent_refuse_prompt_answer':
      ctx.seamCtrl.refusePromptAnswer(step.promptId, step.once)
      break
    case 'inbound_stop_action':
      await runTelegramStopAction(ctx, step)
      break
    case 'agent_bot_reply': {
      const externalId = resolveExternalId(step.conversation)
      await queueLocalReply(ctx.seamCtrl.journal, {
        paneKey: `pane:tg_${ctx.runId}`,
        replyId: step.replyId,
        key: { source: 'telegram', externalId },
        text: step.text,
        turnId: step.turnId
      })
      await ctx.getHost().bridge.drainReplies(TG_BOT_ID)
      break
    }
    case 'agent_fill_answer': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.fillAnswer({
        source: 'telegram',
        account: telegramReplyAccount(TG_BOT_ID),
        externalId,
        deliveryId: step.deliveryId,
        outcome: step.outcome ?? 'answered',
        prose: step.prose,
        failure: step.failure
          ? {
              category: step.failure.category,
              agentName: step.failure.agentName,
              timeZone: step.failure.timeZone,
              ...(step.failure.resetsAt !== undefined
                ? { usageLimit: { resetsAt: step.failure.resetsAt, window: 'session' } }
                : {})
            }
          : undefined,
        failJournalSentOnce: step.failJournalSentOnce
      })
      await ctx.getHost().bridge.drainReplies(TG_BOT_ID)
      break
    }
    case 'agent_enqueue_report_offline': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.enqueueOfflineReport({
        source: 'telegram',
        account: telegramReplyAccount(TG_BOT_ID),
        externalId,
        replyId: step.replyId,
        text: step.text,
        turnId: step.turnId
      })
      break
    }
    case 'post_to_owner': {
      await runPostToOwnerStep({
        source: 'telegram',
        ownerPlace: (botId) => ctx.getHost().ownerPlace(botId),
        journal: ctx.seamCtrl.journal,
        botId: ctx.getBot().id,
        postId: step.postId,
        text: step.text
      })
      await ctx.getHost().bridge.drainReplies(TG_BOT_ID)
      break
    }
    case 'agent_turn_ended': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.setTurnRunning(externalId, null)
      if (step.failJournalEnqueueOnce) {
        ctx.seamCtrl.failNextJournalEnqueue()
      }
      const prevCalls = ctx.fake.recordedCalls.length
      ctx.seamCtrl.emit({
        kind: 'turn-ended',
        conversation: { source: 'telegram', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:tg_${ctx.runId}`,
        turnId: step.turnId,
        stopReason: step.stopReason ?? 'success',
        origin: step.origin,
        lastAssistantMessage: step.lastAssistantMessage,
        ...(step.stateOnly ? { stateOnly: true as const } : {}),
        at: ctx.getNow()
      })
      await ctx.seamCtrl.flushLocalTurnReplies()
      await vi
        .waitFor(
          () => {
            if (ctx.fake.recordedCalls.length > prevCalls || ctx.seamCtrl.rows.length === 0) {
              return
            }
            throw new Error('waiting for Telegram turn-ended')
          },
          { timeout: 1_000 }
        )
        .catch(() => undefined)
      await ctx.getHost().bridge.drainReplies(TG_BOT_ID)
      break
    }
    case 'stop_adapter':
      await ctx.stopHost()
      break
    case 'start_adapter':
      await ctx.startHost()
      break
    case 'restart_adapter':
      await ctx.stopHost()
      await ctx.startHost()
      if (step.sendSnapshot) {
        ctx.seamCtrl.emitSnapshot()
      }
      break
    case 'simulate_conflict':
      ctx.fake.injectNextError(ctx.token, 'getUpdates', {
        status: 409,
        errorCode: 409,
        description: 'Conflict: terminated by other getUpdates request'
      })
      await vi.waitFor(() => {
        if (ctx.getHost().getPollerDiagnostics(TG_BOT_ID)?.pollState !== 'conflict') {
          throw new Error('waiting for Telegram 409 conflict state')
        }
      })
      break
  }
}

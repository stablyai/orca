// Agent, outbox, and lifecycle step handlers for the Feishu/Lark conformance driver.
import { vi } from 'vitest'
import type { ConnectorPrompt } from '../../../../shared/connectors/connector-cloud-contract'
import { larkReplyAccount } from '../../../lark/lark-bridge'
import { larkConversationExternalId } from '../../../lark/lark-message-text'
import { queueLocalReply } from '../../local-connector-replies'
import type { ScenarioStep } from './contract'
import {
  LARK_ACTOR_OPEN_IDS,
  LARK_APP_SCOUT,
  LARK_DM_CHAT_IDS,
  runLarkInboundMessage,
  runLarkPromptAction,
  type LarkStepContext
} from './lark-driver-inbound'

export {
  LARK_ACTOR_OPEN_IDS,
  LARK_APP_SCOUT,
  LARK_BOT_OPEN_ID,
  LARK_DM_CHAT_IDS,
  type LarkStepContext
} from './lark-driver-inbound'

function recordPreRestartStatusIds(ctx: LarkStepContext): void {
  for (const op of ctx.server.ops) {
    if (
      (op.kind === 'send' || op.kind === 'reply') &&
      (op.content?.includes('"action":"stop"') || op.content?.includes('Thinking…'))
    ) {
      ctx.preRestartStatusIds.add(op.messageId)
    }
  }
}

export async function runLarkStep(ctx: LarkStepContext, step: ScenarioStep): Promise<void> {
  const resolveExternalId = (conv: string): string => {
    const existing = ctx.conversations.get(conv)
    if (existing) {
      return existing
    }
    if (conv.startsWith('group_')) {
      const t = ctx.threads.get(conv.slice('group_'.length))
      if (t) {
        return larkConversationExternalId(LARK_APP_SCOUT, t.threadId)
      }
    }
    throw new Error(`Unknown Lark conversation "${conv}"`)
  }

  switch (step.kind) {
    case 'inbound_message':
      await runLarkInboundMessage(ctx, step)
      break
    case 'inbound_prompt_action':
      await runLarkPromptAction(ctx, step)
      break
    case 'inbound_typed_prompt_reply':
    case 'simulate_conflict':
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
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:lark_${ctx.runId}`,
        at: step.turnId
      })
      break
    }
    case 'agent_activity': {
      const externalId = resolveExternalId(step.conversation)
      const prevPatches = ctx.server.ops.filter((op) => op.kind === 'patch').length
      ctx.seamCtrl.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:lark_${ctx.runId}`,
        turnId: 1,
        text: step.text
      })
      await vi
        .waitFor(
          () => {
            if (ctx.server.ops.filter((op) => op.kind === 'patch').length <= prevPatches) {
              throw new Error('waiting for Lark status patch')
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
      ctx.seamCtrl.registerPrompt(externalId, prompt)
      ctx.seamCtrl.emit({
        kind: 'prompt',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:lark_${ctx.runId}`,
        prompt
      })
      await vi.waitFor(() => {
        const card = ctx.server.ops.find(
          (op) =>
            (op.kind === 'send' || op.kind === 'reply') &&
            op.content?.includes(`"promptId":"${step.promptId}"`)
        )
        if (!card) {
          throw new Error(`waiting for Lark prompt card ${step.promptId}`)
        }
        ctx.promptMessageIds.set(step.promptId, card.messageId)
      })
      break
    }
    case 'agent_prompt_answered_in_orca': {
      const externalId = resolveExternalId(step.conversation)
      const msgId = ctx.promptMessageIds.get(step.promptId)
      ctx.seamCtrl.markPromptAnsweredInOrca(externalId, step.promptId, step.answeredWith)
      if (msgId) {
        await vi
          .waitFor(
            () => {
              if (!ctx.server.ops.some((op) => op.kind === 'patch' && op.messageId === msgId)) {
                throw new Error('waiting for retired Lark prompt patch')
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
    case 'inbound_stop_action': {
      const statusOps = ctx.server.ops.filter(
        (op) =>
          (op.kind === 'send' || op.kind === 'reply') && op.content?.includes('"action":"stop"')
      )
      const chosen = statusOps[(step.statusIndex ?? 1) - 1]
      const externalIdMatch = chosen?.content ? /"externalId":"([^"]+)"/.exec(chosen.content) : null
      await ctx.server.pushEvent(LARK_APP_SCOUT, 'card.action.trigger', {
        operator: { open_id: LARK_ACTOR_OPEN_IDS[step.actor] },
        action: {
          tag: 'button',
          value: {
            action: 'stop',
            externalId: externalIdMatch?.[1] ?? resolveExternalId('dm_owner')
          }
        },
        context: {
          open_message_id: chosen?.messageId ?? 'om_missing',
          open_chat_id: LARK_DM_CHAT_IDS.owner
        }
      })
      break
    }
    case 'agent_bot_reply': {
      const externalId = resolveExternalId(step.conversation)
      await queueLocalReply(ctx.seamCtrl.journal, {
        paneKey: `pane:lark_${ctx.runId}`,
        replyId: step.replyId,
        key: { source: 'lark', externalId },
        text: step.text,
        turnId: step.turnId
      })
      await ctx.getService().bridge.drainReplies(LARK_APP_SCOUT)
      break
    }
    case 'agent_fill_answer': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.fillAnswer({
        source: 'lark',
        account: larkReplyAccount(LARK_APP_SCOUT),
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
      await ctx.getService().bridge.drainReplies(LARK_APP_SCOUT)
      break
    }
    case 'agent_enqueue_report_offline': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.enqueueOfflineReport({
        source: 'lark',
        account: larkReplyAccount(LARK_APP_SCOUT),
        externalId,
        replyId: step.replyId,
        text: step.text,
        turnId: step.turnId
      })
      break
    }
    case 'agent_turn_ended': {
      const externalId = resolveExternalId(step.conversation)
      ctx.seamCtrl.setTurnRunning(externalId, null)
      if (step.failJournalEnqueueOnce) {
        ctx.seamCtrl.failNextJournalEnqueue()
      }
      const prevOps = ctx.server.ops.length
      ctx.seamCtrl.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:lark_${ctx.runId}`,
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
            if (ctx.server.ops.length > prevOps || ctx.seamCtrl.rows.length === 0) {
              return
            }
            throw new Error('waiting for Lark turn-ended')
          },
          { timeout: 1_000 }
        )
        .catch(() => undefined)
      await ctx.getService().bridge.drainReplies(LARK_APP_SCOUT)
      break
    }
    case 'stop_adapter':
      recordPreRestartStatusIds(ctx)
      await ctx.stopService()
      break
    case 'start_adapter':
      await ctx.startService()
      break
    case 'restart_adapter':
      recordPreRestartStatusIds(ctx)
      await ctx.stopService()
      await ctx.startService()
      if (step.sendSnapshot) {
        ctx.seamCtrl.emitSnapshot()
      }
      await ctx.getService().bridge.drainReplies(LARK_APP_SCOUT)
      break
  }
}

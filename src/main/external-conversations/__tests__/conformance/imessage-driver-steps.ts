// Step execution for the iMessage conformance driver.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Bot } from '../../../../shared/bot-types'
import type { ConnectorPrompt } from '../../../../shared/connectors/connector-cloud-contract'
import type { createIMessageBridge } from '../../../imessage/imessage-bridge'
import type { OwnerPlaceTarget } from '../../../local-connectors/chat-adapter'
import { sendLocalFiles } from '../../../local-connectors/outbound-files'
import { queueLocalReply } from '../../local-connector-replies'
import { runPostToOwnerStep } from './post-to-owner-step'
import type { ActorId, ScenarioStep } from './contract'
import type { StubSeamController } from './stub-seam'

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde
])

export type IMessageStepContext = {
  readonly runId: number
  readonly dir: string
  readonly account: string
  readonly externalId: string
  readonly seamCtrl: StubSeamController
  getBridge(): ReturnType<typeof createIMessageBridge>
  readonly typedPromptCodes: Map<string, string>
  readonly promptOptionsById: Map<string, readonly { id: string; label: string }[]>
  readonly slowStarted: Map<string, boolean>
  readonly textsBeforeRelease: Map<string, string[]>
  setLatestPromptId(id: string): void
  getBot(): Bot
  setBot(next: Bot): void
  getNow(): number
  advanceNow(ms: number): void
  isStopped(): boolean
  ownerPlace(botId: string): OwnerPlaceTarget | null
  insertInbound(actor: ActorId, text: string, hasAttachment: boolean): void
  pollBridge(): Promise<void>
  stopBridge(): void
  startBridge(): Promise<void>
  restartBridge(sendSnapshot: boolean): Promise<void>
}

export async function runIMessageStep(ctx: IMessageStepContext, step: ScenarioStep): Promise<void> {
  switch (step.kind) {
    case 'inbound_message':
      if (step.attachment?.slow && step.id) {
        ctx.slowStarted.set(step.id, false)
      }
      ctx.insertInbound(step.actor, step.text, Boolean(step.attachment))
      if (!ctx.isStopped()) {
        await ctx.pollBridge()
      }
      break
    case 'release_download':
      ctx.textsBeforeRelease.set(
        step.messageId,
        ctx.seamCtrl.messages.map((m) => m.text)
      )
      break
    case 'advance_clock':
      ctx.advanceNow(step.ms)
      break
    case 'set_bot_paused':
      ctx.setBot({ ...ctx.getBot(), paused: step.paused })
      break
    case 'agent_turn_started':
      ctx.seamCtrl.setTurnRunning(ctx.externalId, step.turnId)
      ctx.seamCtrl.emit({
        kind: 'turn-started',
        conversation: { source: 'imessage', externalId: ctx.externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:im_${ctx.runId}`,
        at: step.turnId
      })
      break
    case 'agent_activity':
      ctx.seamCtrl.emit({
        kind: 'activity',
        conversation: { source: 'imessage', externalId: ctx.externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:im_${ctx.runId}`,
        turnId: 1,
        text: step.text
      })
      break
    case 'agent_prompt': {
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
      ctx.setLatestPromptId(step.promptId)
      ctx.promptOptionsById.set(step.promptId, step.options)
      ctx.seamCtrl.registerPrompt(ctx.externalId, prompt)
      ctx.seamCtrl.emit({
        kind: 'prompt',
        conversation: { source: 'imessage', externalId: ctx.externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:im_${ctx.runId}`,
        prompt
      })
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    }
    case 'agent_prompt_answered_in_orca':
      ctx.seamCtrl.markPromptAnsweredInOrca(ctx.externalId, step.promptId, step.answeredWith)
      if (!ctx.isStopped()) {
        await ctx.pollBridge()
      }
      break
    case 'agent_refuse_prompt_answer':
      ctx.seamCtrl.refusePromptAnswer(step.promptId, step.once)
      break
    case 'inbound_prompt_action': {
      const options = ctx.promptOptionsById.get(step.promptId) ?? []
      const idx = Math.max(1, options.findIndex((o) => o.id === step.optionId) + 1)
      const code = ctx.typedPromptCodes.get(step.promptId) ?? '000000'
      ctx.insertInbound(step.actor, `${idx} ${code}`, false)
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    }
    case 'inbound_typed_prompt_reply': {
      const code = ctx.typedPromptCodes.get(step.promptId) ?? '000000'
      ctx.insertInbound(step.actor, `${step.optionIndex} ${code}`, false)
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    }
    case 'inbound_stop_action':
      break
    case 'agent_bot_reply_files': {
      ctx.advanceNow(2_500)
      const files = step.files.map((f, i) => {
        const filePath = join(ctx.dir, `${step.replyId}-${i}-${f.name}`)
        writeFileSync(filePath, f.kind === 'image' ? VALID_PNG : Buffer.from(f.content, 'utf-8'))
        return { path: filePath, name: f.name }
      })
      const bridge = ctx.getBridge()
      await sendLocalFiles({
        runtime: { imessageHost: { bridge, repliesFilled: () => void bridge.drain() } },
        journal: ctx.seamCtrl.journal,
        paneKey: `pane:im_${ctx.runId}`,
        replyId: step.replyId,
        target: { key: { source: 'imessage', externalId: ctx.externalId }, turnId: step.turnId },
        text: step.text,
        files
      })
      break
    }
    case 'agent_bot_reply':
      await queueLocalReply(ctx.seamCtrl.journal, {
        paneKey: `pane:im_${ctx.runId}`,
        replyId: step.replyId,
        key: { source: 'imessage', externalId: ctx.externalId },
        text: step.text,
        turnId: step.turnId
      })
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    case 'agent_fill_answer':
      ctx.seamCtrl.fillAnswer({
        source: 'imessage',
        account: ctx.account,
        externalId: ctx.externalId,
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
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge().catch(() => undefined)
      }
      break
    case 'agent_enqueue_report_offline':
      ctx.seamCtrl.enqueueOfflineReport({
        source: 'imessage',
        account: ctx.account,
        externalId: ctx.externalId,
        replyId: step.replyId,
        text: step.text,
        turnId: step.turnId
      })
      break
    case 'post_to_owner': {
      await runPostToOwnerStep({
        source: 'imessage',
        ownerPlace: (botId) => ctx.ownerPlace(botId),
        journal: ctx.seamCtrl.journal,
        botId: ctx.getBot().id,
        postId: step.postId,
        text: step.text
      })
      if (!ctx.isStopped()) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    }
    case 'agent_turn_ended':
      ctx.seamCtrl.setTurnRunning(ctx.externalId, null)
      if (step.failJournalEnqueueOnce) {
        ctx.seamCtrl.failNextJournalEnqueue()
      }
      ctx.advanceNow(2_500)
      ctx.seamCtrl.emit({
        kind: 'turn-ended',
        conversation: { source: 'imessage', externalId: ctx.externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:im_${ctx.runId}`,
        turnId: step.turnId,
        stopReason: step.stopReason ?? 'success',
        origin: step.origin,
        lastAssistantMessage: step.lastAssistantMessage,
        ...(step.stateOnly ? { stateOnly: true as const } : {}),
        at: ctx.getNow()
      })
      await ctx.seamCtrl.flushLocalTurnReplies()
      if (!ctx.isStopped() && !step.failJournalEnqueueOnce) {
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
      }
      break
    case 'stop_adapter':
      ctx.stopBridge()
      break
    case 'start_adapter':
      await ctx.startBridge()
      break
    case 'restart_adapter':
      await ctx.restartBridge(Boolean(step.sendSnapshot))
      break
    case 'simulate_conflict':
      break
  }
}

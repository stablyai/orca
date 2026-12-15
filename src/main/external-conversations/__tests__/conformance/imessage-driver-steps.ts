// Step execution for the iMessage conformance driver.
import { dirname } from 'node:path'
import type { Bot } from '../../../../shared/bot-types'
import type { ConnectorPrompt } from '../../../../shared/connectors/connector-cloud-contract'
import { lockLogin } from '../../../imessage/imessage-worker'
import { queueLocalReply } from '../../local-connector-replies'
import type { ActorId, AdapterObservation, ScenarioStep } from './contract'
import type { StubSeamController } from './stub-seam'

export type IMessageStepContext = {
  readonly runId: number
  readonly account: string
  readonly externalId: string
  readonly chatDbPath: string
  readonly seamCtrl: StubSeamController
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
  insertInbound(actor: ActorId, text: string, hasAttachment: boolean): void
  pollBridge(): Promise<void>
  stopBridge(): void
  startBridge(): Promise<void>
  restartBridge(sendSnapshot: boolean): Promise<void>
  setHealth(health: AdapterObservation['health']): void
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
      if (step.nextPrompt) {
        ctx.promptOptionsById.set(step.nextPrompt.promptId, step.nextPrompt.options)
      }
      ctx.seamCtrl.registerPrompt(ctx.externalId, prompt, step.nextPrompt)
      ctx.seamCtrl.emit({
        kind: 'prompt',
        conversation: { source: 'imessage', externalId: ctx.externalId },
        worktreeId: 'ws-conformance',
        paneKey: `pane:im_${ctx.runId}`,
        prompt
      })
      if (!ctx.isStopped()) {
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
      ctx.seamCtrl.refusePromptAnswer(step.promptId)
      break
    case 'inbound_prompt_action': {
      const options = ctx.promptOptionsById.get(step.promptId) ?? []
      const idx = Math.max(1, options.findIndex((o) => o.id === step.optionId) + 1)
      const code = ctx.typedPromptCodes.get(step.promptId) ?? '000000'
      const beforeCount = ctx.typedPromptCodes.size
      ctx.insertInbound(step.actor, `${idx} ${code}`, false)
      if (!ctx.isStopped()) {
        for (const knownId of ctx.promptOptionsById.keys()) {
          if (!ctx.typedPromptCodes.has(knownId)) {
            ctx.setLatestPromptId(knownId)
            break
          }
        }
        ctx.advanceNow(2_500)
        await ctx.pollBridge()
        if (ctx.typedPromptCodes.size === beforeCount) {
          ctx.advanceNow(2_500)
          await ctx.pollBridge()
        }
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
      await Promise.resolve()
      await Promise.resolve()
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
    case 'simulate_conflict': {
      const dir = dirname(ctx.chatDbPath)
      const firstLock = lockLogin(dir)
      try {
        lockLogin(dir)
      } catch (error: unknown) {
        if (error instanceof Error && error.message === 'IMESSAGE_LOCKED') {
          ctx.setHealth('conflict')
        }
      } finally {
        firstLock.close()
      }
      break
    }
  }
}

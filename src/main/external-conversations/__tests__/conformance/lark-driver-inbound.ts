// Inbound WS message and card-action step handlers for the Feishu/Lark conformance driver.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { FakeLarkServer } from '../../../lark/__tests__/fake-lark-server'
import type { LarkHostService } from '../../../lark/lark-host-service'
import { larkConversationExternalId } from '../../../lark/lark-message-text'
import { sendLocalFiles } from '../../../local-connectors/outbound-files'
import type { ActorId, ScenarioStep } from './contract'
import type { StubSeamController } from './stub-seam'

export const LARK_APP_SCOUT = 'cli_a1b2c3d4e5f60001'
export const LARK_BOT_OPEN_ID = 'ou_bot_scout'
export const LARK_OTHER_BOT_OPEN_ID = 'ou_bot_pip'
export const LARK_GROUP_CHAT_ID = 'oc_group_eng'
export const LARK_ACTOR_OPEN_IDS: Record<ActorId, string> = {
  owner: 'ou_owner_maya',
  member: 'ou_member_daniel',
  stranger: 'ou_stranger_nora',
  other_bot: LARK_OTHER_BOT_OPEN_ID
}
export const LARK_DM_CHAT_IDS: Record<ActorId, string> = {
  owner: 'oc_dm_owner',
  member: 'oc_dm_member',
  stranger: 'oc_dm_stranger',
  other_bot: 'oc_dm_other_bot'
}
const VALID_PNG = Buffer.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  ...Array<number>(32).fill(5)
])

export type LarkStepContext = {
  readonly runId: number
  readonly dir: string
  readonly server: FakeLarkServer
  readonly seamCtrl: StubSeamController
  readonly threads: Map<string, { threadId: string; rootMessageId: string }>
  readonly conversations: Map<string, string>
  readonly promptMessageIds: Map<string, string>
  readonly refusedPromptIds: Map<string, number>
  readonly closedViaAckPromptIds: Set<string>
  readonly preRestartStatusIds: Set<string>
  readonly slowGates: Map<string, { promise: Promise<void>; resolve: () => void }>
  readonly slowStarted: Map<string, boolean>
  readonly textsBeforeRelease: Map<string, string[]>
  getService(): LarkHostService
  getBot(): Bot
  setBot(next: Bot): void
  getNow(): number
  advanceNow(ms: number): void
  nextMsgSeq(): number
  stopService(): Promise<void>
  startService(): Promise<void>
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve
  })
  return { promise, resolve: resolveFn }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function runLarkInboundMessage(
  ctx: LarkStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_message' }>
): Promise<void> {
  const messageId = step.id ?? `om_conf_${ctx.nextMsgSeq()}`
  const isGroup = step.place.kind === 'group'
  const chatId =
    step.place.kind === 'group' ? LARK_GROUP_CHAT_ID : LARK_DM_CHAT_IDS[step.place.actor]
  const threadInfo =
    step.place.kind === 'group' && step.place.thread
      ? ctx.threads.get(step.place.thread)
      : undefined
  const mentions: { key: string; id: { open_id: string }; name: string }[] = []
  let rawText = step.text
  if (step.mentionBot) {
    mentions.push({ key: '@_user_1', id: { open_id: LARK_BOT_OPEN_ID }, name: 'Scout' })
    rawText = `@_user_1 ${step.text}`
  } else if (step.mentionOtherBot) {
    mentions.push({ key: '@_user_1', id: { open_id: LARK_OTHER_BOT_OPEN_ID }, name: 'Pip' })
    rawText = `@_user_1 ${step.text}`
  }
  let msgType = 'text'
  let content = JSON.stringify({ text: rawText })
  if (step.attachment) {
    const fileKey = step.attachment.slow ? `slow_${messageId}` : `fk_${messageId}`
    if (step.attachment.slow) {
      ctx.slowGates.set(messageId, createDeferred())
      ctx.slowStarted.set(messageId, false)
    }
    if (step.attachment.sizeBytes > 20 * 1024 * 1024) {
      ctx.server.addResource(messageId, fileKey, {
        bytes: Buffer.from(JSON.stringify({ code: 234037, msg: 'file too large' })),
        status: 413,
        contentType: 'application/json'
      })
      msgType = 'file'
      content = JSON.stringify({ file_key: fileKey, file_name: step.attachment.name })
    } else {
      ctx.server.addResource(messageId, fileKey, { bytes: VALID_PNG, contentType: 'image/png' })
      msgType = 'post'
      content = JSON.stringify({
        content: [
          [
            { tag: 'text', text: rawText },
            { tag: 'img', image_key: fileKey }
          ]
        ]
      })
    }
  }
  const prevSeamCount = ctx.seamCtrl.messages.length
  await ctx.server.pushEvent(LARK_APP_SCOUT, 'im.message.receive_v1', {
    sender: {
      sender_id: { open_id: LARK_ACTOR_OPEN_IDS[step.actor] },
      sender_type: step.actor === 'other_bot' ? 'app' : 'user'
    },
    message: {
      message_id: messageId,
      chat_id: chatId,
      chat_type: isGroup ? 'group' : 'p2p',
      ...(threadInfo ? { thread_id: threadInfo.threadId, root_id: threadInfo.rootMessageId } : {}),
      message_type: msgType,
      content,
      ...(mentions.length > 0 ? { mentions } : {})
    }
  })
  if (step.attachment?.slow) {
    await vi.waitFor(() => {
      if (ctx.slowStarted.get(messageId) !== true) {
        throw new Error('waiting for slow Lark download start')
      }
    })
    return
  }
  if (step.bindThread) {
    await vi
      .waitFor(
        () => {
          const found = ctx.getService().stateStore.findThread(LARK_APP_SCOUT, {
            rootMessageId: messageId
          })
          if (!found) {
            throw new Error('waiting for Lark thread binding')
          }
          ctx.threads.set(step.bindThread!, {
            threadId: found.threadId,
            rootMessageId: found.rootMessageId
          })
          ctx.conversations.set(
            `group_${step.bindThread}`,
            larkConversationExternalId(LARK_APP_SCOUT, found.threadId)
          )
        },
        { timeout: step.actor === 'other_bot' ? 150 : 1_500, interval: 10 }
      )
      .catch(() => undefined)
  }
  const expectSeam =
    !ctx.getBot().paused &&
    step.actor !== 'stranger' &&
    step.actor !== 'other_bot' &&
    !step.mentionOtherBot &&
    (step.place.kind === 'dm' || step.mentionBot || Boolean(threadInfo)) &&
    !(step.attachment && step.attachment.sizeBytes > 20 * 1024 * 1024)
  await vi
    .waitFor(
      () => {
        if (expectSeam) {
          if (ctx.seamCtrl.messages.length > prevSeamCount || ctx.seamCtrl.cancels.length > 0) {
            return
          }
          throw new Error('waiting for Lark inbound routing')
        }
        if (ctx.server.ops.some((op) => op.targetId === messageId)) {
          return
        }
        throw new Error('waiting for Lark notice')
      },
      { timeout: expectSeam ? 1_500 : 250, interval: 10 }
    )
    .catch(() => undefined)
}

export async function runLarkPromptAction(
  ctx: LarkStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_prompt_action' }>
): Promise<void> {
  await vi
    .waitFor(
      () => {
        const card = ctx.server.ops.find(
          (op) =>
            (op.kind === 'send' || op.kind === 'reply') &&
            op.content?.includes(`"promptId":"${step.promptId}"`)
        )
        if (!card) {
          throw new Error(`waiting for Lark prompt card ${step.promptId}`)
        }
        ctx.promptMessageIds.set(step.promptId, card.messageId)
      },
      { timeout: 1_500 }
    )
    .catch(() => undefined)
  const openMessageId = ctx.promptMessageIds.get(step.promptId) ?? `missing_${step.promptId}`
  const ack = await ctx.server.pushEvent(LARK_APP_SCOUT, 'card.action.trigger', {
    operator: { open_id: LARK_ACTOR_OPEN_IDS[step.actor] },
    action: {
      tag: 'button',
      value: { action: 'answer', promptId: step.promptId, optionId: step.optionId }
    },
    context: { open_message_id: openMessageId, open_chat_id: LARK_DM_CHAT_IDS.owner }
  })
  if (isObjectRecord(ack.ackData)) {
    const toast = isObjectRecord(ack.ackData.toast) ? ack.ackData.toast : null
    if (toast?.type === 'warning') {
      ctx.refusedPromptIds.set(step.promptId, (ctx.refusedPromptIds.get(step.promptId) ?? 0) + 1)
    }
    if (isObjectRecord(ack.ackData.card)) {
      ctx.closedViaAckPromptIds.add(step.promptId)
    }
  }
}

export async function runLarkStopAction(
  ctx: LarkStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_stop_action' }>,
  fallbackExternalId: string
): Promise<void> {
  const statusOps = ctx.server.ops.filter(
    (op) => (op.kind === 'send' || op.kind === 'reply') && op.content?.includes('"action":"stop"')
  )
  const chosen = statusOps[(step.statusIndex ?? 1) - 1]
  const externalIdMatch = chosen?.content ? /"externalId":"([^"]+)"/.exec(chosen.content) : null
  await ctx.server.pushEvent(LARK_APP_SCOUT, 'card.action.trigger', {
    operator: { open_id: LARK_ACTOR_OPEN_IDS[step.actor] },
    action: {
      tag: 'button',
      value: { action: 'stop', externalId: externalIdMatch?.[1] ?? fallbackExternalId }
    },
    context: {
      open_message_id: chosen?.messageId ?? 'om_missing',
      open_chat_id: LARK_DM_CHAT_IDS.owner
    }
  })
}

export async function runLarkBotReplyFiles(
  ctx: LarkStepContext,
  step: Extract<ScenarioStep, { kind: 'agent_bot_reply_files' }>,
  externalId: string
): Promise<void> {
  const prepared = step.files.map((f, i) => {
    const filePath = join(ctx.dir, `${step.replyId}-${i}-${f.name}`)
    writeFileSync(filePath, f.kind === 'image' ? VALID_PNG : Buffer.from(f.content, 'utf-8'))
    return { path: filePath, name: f.name }
  })
  await sendLocalFiles({
    runtime: { larkHost: ctx.getService() },
    journal: ctx.seamCtrl.journal,
    paneKey: `pane:lark_${ctx.runId}`,
    replyId: step.replyId,
    target: { key: { source: 'lark', externalId }, turnId: step.turnId },
    text: step.text,
    files: prepared
  })
}

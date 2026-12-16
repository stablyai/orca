// Inbound update and callback step handlers for the Telegram conformance driver.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { sendLocalFiles } from '../../../local-connectors/outbound-files'
import type { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import type { TelegramMessage } from '../../../telegram/telegram-api-types'
import type { TelegramHostService } from '../../../telegram/telegram-host-service'
import type { ActorId, ScenarioStep } from './contract'
import type { StubSeamController } from './stub-seam'
import type { TelegramSentRecord } from './telegram-driver-observe'

export const TG_BOT_ID = '800101'
export const TG_BOT_USERNAME = 'scout_conf_bot'
export const TG_OTHER_BOT_USERNAME = 'pip_conf_bot'
export const TG_GROUP_CHAT_ID = -1009001
export const TG_ACTOR_IDS: Record<ActorId, number> = {
  owner: 5001,
  member: 5002,
  stranger: 6009,
  other_bot: 800202
}
export const TG_ACTOR_NAMES: Record<ActorId, { first: string; last?: string; username?: string }> =
  {
    owner: { first: 'Maya', last: 'Lin', username: 'mayalin' },
    member: { first: 'Daniel', last: 'Cho', username: 'danielcho' },
    stranger: { first: 'Nora', last: 'Vance', username: 'noravance' },
    other_bot: { first: 'Pip', username: TG_OTHER_BOT_USERNAME }
  }
const VALID_PNG = new Uint8Array([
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

export type TelegramStepContext = {
  readonly runId: number
  readonly dir: string
  readonly token: string
  readonly fake: FakeTelegramServer
  readonly seamCtrl: StubSeamController
  readonly sentRecords: TelegramSentRecord[]
  readonly promptIdByCallbackQueryId: Map<string, string>
  readonly preRestartStatusMessageIds: Set<number>
  readonly slowGates: Map<string, { promise: Promise<void>; resolve: () => void }>
  readonly slowStarted: Map<string, boolean>
  readonly textsBeforeRelease: Map<string, string[]>
  readonly pendingPromptMeta: Map<string, { summary: string; options: readonly { id: string }[] }>
  readonly threads: Map<string, number>
  readonly conversations: Map<string, string>
  getHost(): TelegramHostService
  getBot(): Bot
  setBot(next: Bot): void
  getNow(): number
  advanceNow(ms: number): void
  stopHost(): Promise<void>
  startHost(): Promise<void>
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveFn: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve
  })
  return { promise, resolve: resolveFn }
}

export async function runTelegramInboundMessage(
  ctx: TelegramStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_message' }>
): Promise<void> {
  const messageId = 101 + ctx.fake.recordedCalls.length + ctx.seamCtrl.messages.length * 3
  const isGroup = step.place.kind === 'group'
  const chatId = step.place.kind === 'group' ? TG_GROUP_CHAT_ID : TG_ACTOR_IDS[step.place.actor]
  const nowSec = Math.floor(ctx.getNow() / 1000)
  const actor = TG_ACTOR_NAMES[step.actor]
  const threadRootId =
    step.place.kind === 'group' && step.place.thread
      ? ctx.threads.get(step.place.thread)
      : undefined
  const rawText = step.mentionBot
    ? `@${TG_BOT_USERNAME} ${step.text}`
    : step.mentionOtherBot
      ? `@${TG_OTHER_BOT_USERNAME} ${step.text}`
      : step.text
  const message: TelegramMessage = {
    message_id: messageId,
    date: nowSec,
    chat: isGroup
      ? { id: chatId, type: 'supergroup', title: 'Engineering' }
      : { id: chatId, type: 'private' },
    from: {
      id: TG_ACTOR_IDS[step.actor],
      is_bot: step.actor === 'other_bot',
      first_name: actor.first,
      ...(actor.last ? { last_name: actor.last } : {}),
      ...(actor.username ? { username: actor.username } : {})
    },
    ...(threadRootId !== undefined
      ? {
          reply_to_message: {
            message_id: threadRootId,
            date: nowSec - 1,
            chat: { id: chatId, type: 'supergroup', title: 'Engineering' }
          }
        }
      : {}),
    text: rawText
  }
  if (step.attachment) {
    const keyId = step.id ?? `m_${messageId}`
    const fileId = step.attachment.slow ? `slow_${keyId}` : `file_${keyId}`
    if (step.attachment.slow) {
      ctx.slowGates.set(keyId, createDeferred())
      ctx.slowStarted.set(keyId, false)
    }
    if (step.attachment.sizeBytes > 20 * 1024 * 1024) {
      message.document = {
        file_id: fileId,
        file_unique_id: `u_${fileId}`,
        file_name: step.attachment.name,
        file_size: step.attachment.sizeBytes
      }
    } else {
      const path = step.attachment.slow ? `slow/${keyId}.png` : `photos/${fileId}.png`
      ctx.fake.addDownloadableFile(ctx.token, fileId, path, VALID_PNG)
      message.photo = [
        { file_id: fileId, file_unique_id: `u_${fileId}`, width: 1, height: 1, file_size: 40 }
      ]
    }
  }
  if (step.bindThread) {
    ctx.threads.set(step.bindThread, messageId)
    ctx.conversations.set(
      `group_${step.bindThread}`,
      `telegram:${TG_BOT_ID}:${TG_GROUP_CHAT_ID}:chain:${messageId}`
    )
  }
  const prevSeamCount = ctx.seamCtrl.messages.length
  const prevSentCount = ctx.sentRecords.length
  ctx.fake.pushUpdate(ctx.token, { message })
  if (step.attachment?.slow && step.id) {
    const slowId = step.id
    await vi.waitFor(() => {
      if (ctx.slowStarted.get(slowId) !== true) {
        throw new Error('waiting for slow Telegram download start')
      }
    })
    return
  }
  const expectSeam =
    !ctx.getBot().paused &&
    step.actor !== 'stranger' &&
    step.actor !== 'other_bot' &&
    !step.mentionOtherBot &&
    (step.place.kind === 'dm' || step.mentionBot || threadRootId !== undefined) &&
    !(step.attachment && step.attachment.sizeBytes > 20 * 1024 * 1024)
  await vi
    .waitFor(
      () => {
        if (expectSeam) {
          if (ctx.seamCtrl.messages.length > prevSeamCount || ctx.seamCtrl.cancels.length > 0) {
            return
          }
          throw new Error('waiting for Telegram message routing')
        }
        if (ctx.sentRecords.length > prevSentCount) {
          return
        }
        throw new Error('waiting for Telegram notice')
      },
      { timeout: expectSeam ? 1_500 : 250, interval: 10 }
    )
    .catch(() => undefined)
}

export async function runTelegramPromptAction(
  ctx: TelegramStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_prompt_action' }>
): Promise<void> {
  await vi
    .waitFor(
      () => {
        if (!ctx.sentRecords.some((rec) => rec.promptId === step.promptId)) {
          throw new Error(`waiting for Telegram prompt ${step.promptId}`)
        }
      },
      { timeout: 1_500 }
    )
    .catch(() => undefined)
  const card = ctx.sentRecords.find((rec) => rec.promptId === step.promptId)
  const meta = ctx.pendingPromptMeta.get(step.promptId)
  const optIdx = Math.max(0, meta?.options.findIndex((o) => o.id === step.optionId) ?? 0)
  const callbackData = card?.callbackData[optIdx] ?? `p:missing:${optIdx}`
  const queryId = `cb_${step.promptId}_${step.actor}_${ctx.fake.recordedCalls.length}`
  ctx.promptIdByCallbackQueryId.set(queryId, step.promptId)
  const actor = TG_ACTOR_NAMES[step.actor]
  ctx.fake.pushUpdate(ctx.token, {
    callback_query: {
      id: queryId,
      from: {
        id: TG_ACTOR_IDS[step.actor],
        is_bot: false,
        first_name: actor.first,
        ...(actor.last ? { last_name: actor.last } : {})
      },
      data: callbackData
    }
  })
  await vi
    .waitFor(
      () => {
        const acked = ctx.fake.recordedCalls.some(
          (c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === queryId
        )
        if (!acked) {
          throw new Error('waiting for callback ack')
        }
      },
      { timeout: 1_500 }
    )
    .catch(() => undefined)
}

export async function runTelegramStopAction(
  ctx: TelegramStepContext,
  step: Extract<ScenarioStep, { kind: 'inbound_stop_action' }>
): Promise<void> {
  const statusCards = ctx.sentRecords.filter((r) => r.isStatus)
  const chosen = statusCards[(step.statusIndex ?? 1) - 1]
  const data = chosen?.callbackData[0] ?? 's:missing'
  const queryId = `cb_stop_${ctx.fake.recordedCalls.length}`
  const actor = TG_ACTOR_NAMES[step.actor]
  ctx.fake.pushUpdate(ctx.token, {
    callback_query: {
      id: queryId,
      from: { id: TG_ACTOR_IDS[step.actor], is_bot: false, first_name: actor.first },
      data
    }
  })
  await vi
    .waitFor(
      () => {
        const acked = ctx.fake.recordedCalls.some(
          (c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === queryId
        )
        if (!acked) {
          throw new Error('waiting for stop callback ack')
        }
      },
      { timeout: 1_500 }
    )
    .catch(() => undefined)
}

export async function runTelegramBotReplyFiles(
  ctx: TelegramStepContext,
  step: Extract<ScenarioStep, { kind: 'agent_bot_reply_files' }>,
  externalId: string
): Promise<void> {
  const prepared = step.files.map((f, i) => {
    const filePath = join(ctx.dir, `${step.replyId}-${i}-${f.name}`)
    writeFileSync(filePath, f.kind === 'image' ? VALID_PNG : Buffer.from(f.content, 'utf-8'))
    return { path: filePath, name: f.name }
  })
  await sendLocalFiles({
    runtime: { telegramHost: ctx.getHost() },
    journal: ctx.seamCtrl.journal,
    paneKey: `pane:tg_${ctx.runId}`,
    replyId: step.replyId,
    target: { key: { source: 'telegram', externalId }, turnId: step.turnId },
    text: step.text,
    files: prepared
  })
}

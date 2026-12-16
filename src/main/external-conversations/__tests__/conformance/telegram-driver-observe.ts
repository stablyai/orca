// Extracts adapter-neutral AdapterObservation records from FakeTelegramServer calls + StubSeam.
import type { FakeTelegramRecordedCall } from '../../../telegram/__tests__/fake-telegram-server'
import type { AdapterObservation, NoticeKind, ObservedNotice, ObservedPromptCard } from './contract'
import type { StubSeamController } from './stub-seam'

export type TelegramSentRecord = {
  callIndex: number
  messageId: number
  text: string
  callbackData: string[]
  hasKeyboard: boolean
  isStatus: boolean
  promptId?: string
}

export type TelegramDriverTracker = {
  readonly sentRecords: readonly TelegramSentRecord[]
  readonly promptIdByCallbackToken: ReadonlyMap<string, string>
  readonly preRestartStatusMessageIds: ReadonlySet<number>
  readonly textsBeforeDownloadRelease: ReadonlyMap<string, readonly string[]>
  readonly slowDownloadStarted: ReadonlyMap<string, boolean>
  readonly health: () => AdapterObservation['health']
}

function classifyTelegramNotice(text: string): NoticeKind | null {
  const lower = text.toLowerCase()
  if (lower.includes('only the owner or invited people can ask')) {
    return 'not_allowed'
  }
  if (lower.includes('is paused.')) {
    return 'bot_paused'
  }
  if (lower.includes('over the 20 mb limit')) {
    return 'oversized_file'
  }
  return null
}

export function extractInlineCallbackData(replyMarkup: unknown): string[] {
  if (
    typeof replyMarkup !== 'object' ||
    replyMarkup === null ||
    !('inline_keyboard' in replyMarkup)
  ) {
    return []
  }
  const kb = replyMarkup.inline_keyboard
  if (!Array.isArray(kb)) {
    return []
  }
  const out: string[] = []
  for (const row of kb) {
    if (!Array.isArray(row)) {
      continue
    }
    for (const button of row) {
      if (typeof button === 'object' && button !== null && 'callback_data' in button) {
        if (typeof button.callback_data === 'string') {
          out.push(button.callback_data)
        }
      }
    }
  }
  return out
}

export function buildTelegramObservation(
  calls: readonly FakeTelegramRecordedCall[],
  seam: StubSeamController,
  tracker: TelegramDriverTracker
): AdapterObservation {
  const notices: ObservedNotice[] = []
  const outboundAnswers: string[] = []
  const outboundFiles: { kind: 'image' | 'file' }[] = []
  const longAnswerPayloads: string[] = []
  const statusMessageIds = new Set<number>()
  const clearedStatusIds = new Set<number>()
  const statusUpdates: string[] = []
  const promptCards = new Map<string, ObservedPromptCard>()
  const promptIdByMessageId = new Map<number, string>()
  let ackAddedCount = 0
  let ackRemovedCount = 0

  for (const rec of tracker.sentRecords) {
    if (rec.isStatus) {
      statusMessageIds.add(rec.messageId)
      continue
    }
    if (rec.promptId) {
      promptIdByMessageId.set(rec.messageId, rec.promptId)
      const prev = promptCards.get(rec.promptId)
      promptCards.set(rec.promptId, {
        promptId: rec.promptId,
        postedCount: (prev?.postedCount ?? 0) + 1,
        closed: prev?.closed ?? false,
        refusedActionCount: prev?.refusedActionCount ?? 0
      })
      continue
    }
    const noticeKind = classifyTelegramNotice(rec.text)
    if (noticeKind) {
      notices.push({ kind: noticeKind, text: rec.text })
    } else if (rec.text.trim()) {
      if (!seam.hasAgentReply()) {
        notices.push({ kind: 'command_reply', text: rec.text })
      }
      outboundAnswers.push(rec.text)
    }
  }

  const refusedQueryCallbacks = new Map<string, number>()
  for (const call of calls) {
    if (call.method === 'setMessageReaction') {
      const reaction = call.body.reaction
      if (Array.isArray(reaction) && reaction.length > 0) {
        ackAddedCount += 1
      } else if (Array.isArray(reaction) && reaction.length === 0) {
        ackRemovedCount += 1
      }
      continue
    }
    if (call.method === 'sendPhoto') {
      outboundFiles.push({ kind: 'image' })
      continue
    }
    if (call.method === 'sendDocument' && call.rawBody) {
      if (call.body._filename === 'reply.md') {
        longAnswerPayloads.push(call.rawBody.toString('utf-8'))
      } else {
        outboundFiles.push({ kind: 'file' })
      }
      continue
    }
    if (call.method === 'deleteMessage') {
      const msgId = Number(call.body.message_id ?? 0)
      if (statusMessageIds.has(msgId)) {
        clearedStatusIds.add(msgId)
      }
      continue
    }
    if (call.method === 'editMessageText') {
      const msgId = Number(call.body.message_id ?? 0)
      const text = typeof call.body.text === 'string' ? call.body.text : ''
      const hasKeyboard = extractInlineCallbackData(call.body.reply_markup).length > 0
      if (statusMessageIds.has(msgId)) {
        statusUpdates.push(text)
      }
      const promptId = promptIdByMessageId.get(msgId)
      if (promptId && !hasKeyboard) {
        const prev = promptCards.get(promptId)
        if (prev) {
          promptCards.set(promptId, { ...prev, closed: true })
        }
      }
      continue
    }
    if (call.method === 'answerCallbackQuery') {
      const queryId =
        typeof call.body.callback_query_id === 'string' ? call.body.callback_query_id : ''
      const showAlert = call.body.show_alert === true
      const text = typeof call.body.text === 'string' ? call.body.text : ''
      if (showAlert || text.includes('already been answered')) {
        const promptId = tracker.promptIdByCallbackToken.get(queryId)
        if (promptId) {
          refusedQueryCallbacks.set(promptId, (refusedQueryCallbacks.get(promptId) ?? 0) + 1)
        }
      }
    }
  }

  for (const [promptId, count] of refusedQueryCallbacks) {
    const prev = promptCards.get(promptId)
    if (prev) {
      promptCards.set(promptId, { ...prev, refusedActionCount: count })
    }
  }

  let orphansAfterRestart = 0
  for (const id of tracker.preRestartStatusMessageIds) {
    if (!clearedStatusIds.has(id)) {
      orphansAfterRestart += 1
    }
  }

  return {
    seamMessages: [...seam.messages],
    seamAnswers: [...seam.answers],
    seamCancels: [...seam.cancels],
    outboundAnswers,
    outboundFiles,
    longAnswerPayloads,
    notices,
    ackAddedCount,
    ackRemovedCount,
    status: {
      appeared: statusMessageIds.size > 0,
      updates: statusUpdates,
      cleared:
        statusMessageIds.size > 0 && [...statusMessageIds].every((id) => clearedStatusIds.has(id)),
      orphansAfterRestart
    },
    promptCards,
    typedPromptCodes: new Map(),
    textsBeforeDownloadRelease: new Map(tracker.textsBeforeDownloadRelease),
    slowDownloadStarted: new Map(tracker.slowDownloadStarted),
    health: tracker.health()
  }
}

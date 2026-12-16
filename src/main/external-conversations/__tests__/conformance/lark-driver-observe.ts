// Extracts adapter-neutral AdapterObservation records from FakeLarkServer traffic + StubSeam.
import type { RecordedMessageOp } from '../../../lark/__tests__/fake-lark-server'
import type { AdapterObservation, NoticeKind, ObservedNotice, ObservedPromptCard } from './contract'
import type { StubSeamController } from './stub-seam'

export type LarkDriverTracker = {
  readonly uploadedPayloads: string[]
  readonly deletedReactionCount: () => number
  readonly refusedPromptIds: ReadonlyMap<string, number>
  readonly closedViaAckPromptIds: ReadonlySet<string>
  readonly preRestartStatusIds: ReadonlySet<string>
  readonly textsBeforeDownloadRelease: ReadonlyMap<string, readonly string[]>
  readonly slowDownloadStarted: ReadonlyMap<string, boolean>
  readonly health: () => AdapterObservation['health']
}

function classifyLarkNotice(text: string): NoticeKind | null {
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

function extractCardText(raw: string | undefined): string {
  if (!raw) {
    return ''
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return raw
    }
    if ('text' in parsed && typeof parsed.text === 'string') {
      return parsed.text
    }
    return raw
  } catch {
    return raw
  }
}

function isStatusCardContent(content: string | undefined): boolean {
  if (!content) {
    return false
  }
  return content.includes('"action":"stop"') || content.includes('Thinking…')
}

function cardHasButtons(content: string | undefined): boolean {
  if (!content) {
    return false
  }
  return content.includes('"tag":"button"')
}

function promptIdFromCard(content: string | undefined): string | null {
  if (!content) {
    return null
  }
  const match = /"promptId":"([^"]+)"/.exec(content)
  return match?.[1] ?? null
}

export function buildLarkObservation(
  ops: readonly RecordedMessageOp[],
  reactions: readonly { messageId: string; emojiType: string }[],
  seam: StubSeamController,
  tracker: LarkDriverTracker
): AdapterObservation {
  const notices: ObservedNotice[] = []
  const outboundAnswers: string[] = []
  const outboundFiles: { kind: 'image' | 'file' }[] = []
  const statusCardIds = new Set<string>()
  const clearedStatusIds = new Set<string>()
  const statusUpdates: string[] = []
  const promptCards = new Map<string, ObservedPromptCard>()
  const promptIdByMessageId = new Map<string, string>()

  for (const op of ops) {
    if (op.kind === 'send' || op.kind === 'reply') {
      if (op.msgType === 'image' || op.msgType === 'file') {
        outboundFiles.push({ kind: op.msgType })
        continue
      }
      const promptId = promptIdFromCard(op.content)
      if (promptId) {
        promptIdByMessageId.set(op.messageId, promptId)
        const prev = promptCards.get(promptId)
        promptCards.set(promptId, {
          promptId,
          postedCount: (prev?.postedCount ?? 0) + 1,
          closed: prev?.closed ?? false,
          refusedActionCount: tracker.refusedPromptIds.get(promptId) ?? 0
        })
        continue
      }
      if (isStatusCardContent(op.content)) {
        statusCardIds.add(op.messageId)
        continue
      }
      const text = extractCardText(op.content)
      const noticeKind = classifyLarkNotice(text)
      if (noticeKind) {
        notices.push({ kind: noticeKind, text })
      } else if (text.trim()) {
        if (!seam.hasAgentReply()) {
          notices.push({ kind: 'command_reply', text })
        }
        outboundAnswers.push(text)
      }
      continue
    }

    if (op.kind === 'patch') {
      const promptId = promptIdByMessageId.get(op.messageId)
      if (promptId) {
        const prev = promptCards.get(promptId)
        if (prev && !cardHasButtons(op.content)) {
          promptCards.set(promptId, { ...prev, closed: true })
        }
        continue
      }
      if (statusCardIds.has(op.messageId)) {
        if (isStatusCardContent(op.content)) {
          statusUpdates.push(extractCardText(op.content))
        } else {
          clearedStatusIds.add(op.messageId)
          const text = extractCardText(op.content)
          if (text.trim()) {
            outboundAnswers.push(text)
          }
        }
      }
      continue
    }

    if (op.kind === 'delete' && statusCardIds.has(op.messageId)) {
      clearedStatusIds.add(op.messageId)
    }
  }

  for (const promptId of tracker.closedViaAckPromptIds) {
    const prev = promptCards.get(promptId)
    if (prev) {
      promptCards.set(promptId, { ...prev, closed: true })
    }
  }
  for (const [promptId, count] of tracker.refusedPromptIds) {
    const prev = promptCards.get(promptId)
    if (prev) {
      promptCards.set(promptId, { ...prev, refusedActionCount: count })
    }
  }

  let orphansAfterRestart = 0
  for (const id of tracker.preRestartStatusIds) {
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
    longAnswerPayloads: [...tracker.uploadedPayloads],
    notices,
    ackAddedCount: reactions.length,
    ackRemovedCount: tracker.deletedReactionCount(),
    status: {
      appeared: statusCardIds.size > 0,
      updates: statusUpdates,
      cleared: statusCardIds.size > 0 && [...statusCardIds].every((id) => clearedStatusIds.has(id)),
      orphansAfterRestart
    },
    promptCards,
    typedPromptCodes: new Map(),
    textsBeforeDownloadRelease: new Map(tracker.textsBeforeDownloadRelease),
    slowDownloadStarted: new Map(tracker.slowDownloadStarted),
    health: tracker.health()
  }
}

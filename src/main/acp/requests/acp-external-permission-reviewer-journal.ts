// Journal reader and trusted-user-message windowing for external permission review context.
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalQuestionItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  legacyAgentSessionQuestionAnswers,
  type AgentSessionPromptResponse
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { nativeChatQuestionOptionLabel } from '#shared/native-chat/input/questions/native-chat-question-option-label'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalSqlReaderPool } from '../../native-chat/agent-session-journal/journal-sql-reader-pool'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { AcpExternalPermissionReviewContextTracker } from './acp-external-permission-reviewer-context'
import type { AcpExternalPermissionReviewer } from './acp-external-permission-reviewer-protocol'

export const MAX_RECENT_USER_MESSAGES = 16
const MAX_USER_MESSAGE_CHARS = 6_000
const MAX_USER_MESSAGE_HEAD_CHARS = 4_200
const MAX_ASSISTANT_MESSAGE_CHARS = 4_000
const MAX_TOTAL_USER_MESSAGES_CHARS = 16_000
const WORKER_PROMPT_PREFIX =
  'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.'
const WORKER_TASK_MARKER = '\n=== TASK ===\n'
const SAVED_USER_MESSAGES_LOAD_TIMEOUT_MS = 2_000

/** Keeps the tail of text within `limit` UTF-16 code units without splitting a surrogate pair. */
export function sliceTailAtCodeUnitLimit(text: string, limit: number): string {
  if (text.length <= limit) {
    return text
  }
  let start = text.length - limit
  const code = text.charCodeAt(start)
  // Advance past a trailing low surrogate so slicing never produces an unpaired code unit.
  if (code >= 0xdc00 && code <= 0xdfff && start + 1 < text.length) {
    start += 1
  }
  return text.slice(start)
}

export function normalizeReviewUserText(raw: string): string | null {
  let collapsed = raw.replace(/\r\n/gu, '\n').trim()
  if (!collapsed) {
    return null
  }
  if (collapsed.startsWith(WORKER_PROMPT_PREFIX)) {
    const markerIdx = collapsed.indexOf(WORKER_TASK_MARKER)
    if (markerIdx !== -1) {
      collapsed = `[Dispatched Orca worker task]\n${collapsed.slice(markerIdx + 1)}`
    }
  }
  if (collapsed.length <= MAX_USER_MESSAGE_CHARS) {
    return collapsed
  }
  const ellipsis = '\n...\n'
  const tailBudget = MAX_USER_MESSAGE_CHARS - MAX_USER_MESSAGE_HEAD_CHARS - ellipsis.length
  return `${sliceAtCodeUnitLimit(collapsed, MAX_USER_MESSAGE_HEAD_CHARS)}${ellipsis}${sliceTailAtCodeUnitLimit(collapsed, tailBudget)}`
}

/** Extracts direct human composer text, stripping Orca-prepended context and rejecting agent-origin or idle messages. */
export function extractDirectUserMessageText(
  body: AgentJournalMessageItem,
  prependedContext?: AgentSessionPrependedContext
): string | null {
  if (body.role !== 'user' || body.from !== undefined || body.command?.idle === true) {
    return null
  }
  const leading = prependedContext && 'blocks' in prependedContext ? prependedContext.blocks : 0
  const merged =
    prependedContext && 'textChars' in prependedContext ? prependedContext.textChars : 0
  const texts = body.blocks
    .slice(leading)
    .flatMap((block, index) =>
      block.type === 'text'
        ? [index === 0 && merged > 0 ? block.text.slice(merged) : block.text]
        : []
    )
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
  return texts.length > 0 ? normalizeReviewUserText(texts.join('\n')) : null
}

export function mergeSavedAndLiveUserMessages(
  saved: { first?: string; recent: readonly string[] } | null,
  live: readonly string[]
): { initialUserMessage?: string; recentUserMessages: string[] } {
  const combined: string[] = saved ? [...saved.recent] : []
  let overlap = 0
  for (let len = Math.min(combined.length, live.length); len > 0; len -= 1) {
    let matches = true
    for (let i = 0; i < len; i += 1) {
      if (combined[combined.length - len + i] !== live[i]) {
        matches = false
        break
      }
    }
    if (matches) {
      overlap = len
      break
    }
  }
  for (let i = overlap; i < live.length; i += 1) {
    combined.push(live[i]!)
  }
  const first = saved?.first ?? combined[0]
  const recent =
    combined.length > MAX_RECENT_USER_MESSAGES
      ? combined.slice(-MAX_RECENT_USER_MESSAGES)
      : combined
  if (recent.length === 0) {
    return { recentUserMessages: [] }
  }
  const totalChars = recent.reduce((sum, text) => sum + text.length, 0)
  if ((first === undefined || recent[0] === first) && totalChars <= MAX_TOTAL_USER_MESSAGES_CHARS) {
    return { recentUserMessages: recent }
  }
  if (recent.length === 1) {
    return { recentUserMessages: recent }
  }
  let remaining = MAX_TOTAL_USER_MESSAGES_CHARS - (first?.length ?? 0)
  const selected: string[] = []
  const stopIndex = first !== undefined && recent[0] === first ? 1 : 0
  for (let i = recent.length - 1; i >= stopIndex; i -= 1) {
    const message = recent[i]!
    if (selected.length > 0 && message.length > remaining) {
      break
    }
    selected.push(message)
    remaining -= message.length
  }
  selected.reverse()
  return { ...(first ? { initialUserMessage: first } : {}), recentUserMessages: selected }
}

/** Formats a human-answered question card as trusted user authorization text. */
export function formatAnsweredQuestionForReview(
  body: AgentJournalQuestionItem,
  response?: AgentSessionPromptResponse
): string | null {
  const answers = response
    ? response.kind === 'answers'
      ? response.answers
      : legacyAgentSessionQuestionAnswers(body, response.optionId)
    : body.resolution.state === 'resolved'
      ? (body.resolution.answers ??
        (body.resolution.selectedOptionId
          ? legacyAgentSessionQuestionAnswers(body, body.resolution.selectedOptionId)
          : null))
      : null
  if (!answers || answers.length === 0) {
    return null
  }
  const questions = agentSessionPromptQuestions(body)
  const parts: string[] = []
  for (const answer of answers) {
    const question = questions.find((entry) => entry.id === answer.questionId)
    if (!question) {
      continue
    }
    const chosen: string[] = []
    for (const optionId of answer.optionIds) {
      const option = question.options.find((entry) => entry.id === optionId)
      const label = option
        ? nativeChatQuestionOptionLabel(option.label).shown.trim() || option.label.trim()
        : optionId.trim()
      if (label) {
        chosen.push(label)
      }
    }
    const other = answer.other?.trim()
    if (other) {
      chosen.push(other)
    }
    if (chosen.length === 0) {
      continue
    }
    const promptText = question.question.replace(/\s+/gu, ' ').trim()
    parts.push(`${promptText}: ${chosen.join(', ')}`)
  }
  if (parts.length === 0) {
    return null
  }
  return normalizeReviewUserText(`[Answered question] ${parts.join(' | ')}`)
}

type MessageVisitReader = {
  visitItems: (
    filter: { kinds: readonly ('message' | 'question')[]; signal?: AbortSignal },
    visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void
  ) => Promise<void>
}

/** Reads verified direct human messages and answered questions from a session's persisted journal while keeping O(1) memory. */
export async function readSavedUserMessagesFromJournal(
  reads: MessageVisitReader,
  signal: AbortSignal
): Promise<readonly string[]> {
  let first: string | undefined
  const recent: string[] = []
  await reads.visitItems({ kinds: ['message', 'question'], signal }, (_itemId, _sequence, body) => {
    if ('agentId' in body && body.agentId) {
      return
    }
    const text =
      body.kind === 'message'
        ? extractDirectUserMessageText(body)
        : body.kind === 'question' && body.resolution.state === 'resolved'
          ? formatAnsweredQuestionForReview(body)
          : null
    if (!text) {
      return
    }
    first ??= text
    recent.push(text)
    if (recent.length > MAX_RECENT_USER_MESSAGES) {
      recent.shift()
    }
  })
  if (recent.length === 0) {
    return []
  }
  return first !== undefined && recent.length === MAX_RECENT_USER_MESSAGES && recent[0] !== first
    ? [first, ...recent]
    : recent
}

/** Reads the latest root assistant text tail from the persisted journal for untrusted plan-confirmation context. */
export async function readSavedLastAssistantMessageFromJournal(
  reads: MessageVisitReader,
  signal: AbortSignal
): Promise<string | null> {
  let latest: string | null = null
  await reads.visitItems({ kinds: ['message'], signal }, (_itemId, _sequence, body) => {
    if (
      body.kind !== 'message' ||
      body.role !== 'assistant' ||
      ('agentId' in body && body.agentId)
    ) {
      return
    }
    const texts = body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text.trim()] : []))
      .filter((text) => text.length > 0)
    if (texts.length > 0) {
      const joined = texts.join('\n').replace(/\r\n/gu, '\n').trim()
      if (joined) {
        latest = sliceTailAtCodeUnitLimit(joined, MAX_ASSISTANT_MESSAGE_CHARS)
      }
    }
  })
  return latest
}

/** Lazily loads persisted direct human prompts (and optional last assistant excerpt) once per session with a bounded timeout. */
export async function loadSavedReviewContextMessages(
  tracker: AcpExternalPermissionReviewContextTracker,
  loader: (signal: AbortSignal) => Promise<readonly string[]>,
  signal: AbortSignal,
  assistantLoader?: (signal: AbortSignal) => Promise<string | null>
): Promise<void> {
  if (tracker.hasLoadedSavedUserMessages || signal.aborted) {
    return
  }
  const controller = new AbortController()
  const abortFromParent = (): void => controller.abort()
  signal.addEventListener('abort', abortFromParent, { once: true })
  const timer = setTimeout(() => controller.abort(), SAVED_USER_MESSAGES_LOAD_TIMEOUT_MS)
  try {
    const [saved, lastAssistant] = await Promise.all([
      loader(controller.signal),
      assistantLoader ? assistantLoader(controller.signal).catch(() => null) : Promise.resolve(null)
    ])
    if (!signal.aborted) {
      tracker.seedSavedUserMessages(saved)
      if (lastAssistant) {
        tracker.seedSavedLastAssistantMessage(lastAssistant)
      }
    }
  } catch {
    // Journal lookup is best-effort context; live messages and action review still proceed.
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abortFromParent)
  }
}

/** Attaches journal-backed context readers to an external permission reviewer. */
export function bindExternalPermissionReviewerJournal(
  reviewer: AcpExternalPermissionReviewer | undefined,
  readers: Pick<JournalSqlReaderPool, 'point'>
): AcpExternalPermissionReviewer | undefined {
  if (!reviewer) {
    return undefined
  }
  return {
    ...reviewer,
    readSavedUserMessages: (sessionId, signal) =>
      readSavedUserMessagesFromJournal(journalSqlReads(readers, sessionId), signal),
    readSavedLastAssistantMessage: (sessionId, signal) =>
      readSavedLastAssistantMessageFromJournal(journalSqlReads(readers, sessionId), signal)
  }
}

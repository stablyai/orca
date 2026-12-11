import {
  boundPayload,
  digestPayload
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { AGENT_SESSION_ID_MAX_LENGTH } from '../../../../shared/agent-session/agent-session-wire'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'

export const CODEX_JOURNAL_PROMPT_ID_COMPONENT_MAX_BYTES = 256
export const CODEX_JOURNAL_PROMPT_OPTION_ID_MAX_BYTES = 1024
export const CODEX_PROMPT_MAX_QUESTIONS = 64
export const CODEX_PROMPT_MAX_QUESTION_OPTIONS = 64
export const CODEX_PROMPT_MAX_QUESTION_BYTES = 32 * 1024
export const CODEX_PROMPT_MAX_OPTIONS = 256
export const CODEX_PROMPT_MAX_OPTION_BYTES = 64 * 1024
export const CODEX_PROMPT_MAX_ANSWER_BYTES = 64 * 1024
export const MAX_CODEX_PROMPT_REGISTRY_ENTRIES = 128
export const MAX_CODEX_PROMPT_JOURNAL_BINDINGS = 256
export const MAX_CODEX_PROMPT_REGISTRY_BYTES = 4 * 1024 * 1024
const CODEX_PROMPT_TURN_ID_RESERVED_BYTES = AGENT_SESSION_ID_MAX_LENGTH * 3

type CodexPromptRegistryEntryBounds = {
  threadId: string
  turnId: string | null
  turnIdDigest?: string
  codexItemId: string
  promptKey: string
  questionIds: readonly string[]
  optionAnswers: ReadonlyMap<string, { questionId: string; answer: string }>
  answers: ReadonlyMap<string, string>
  offeredDecisions?: readonly string[]
  formBytes?: number
}

export function codexPromptRegistryEntryBytes(prompt: CodexPromptRegistryEntryBounds): number {
  let bytes = 0
  for (const value of [prompt.threadId, prompt.codexItemId, prompt.promptKey]) {
    bytes += Buffer.byteLength(value, 'utf8')
  }
  const turnId = prompt.turnId ?? prompt.turnIdDigest
  bytes += turnId ? Buffer.byteLength(turnId, 'utf8') : CODEX_PROMPT_TURN_ID_RESERVED_BYTES
  for (const id of prompt.questionIds) {
    bytes += Buffer.byteLength(id, 'utf8')
  }
  for (const entry of prompt.optionAnswers.values()) {
    bytes += Buffer.byteLength(entry.questionId, 'utf8') + Buffer.byteLength(entry.answer, 'utf8')
  }
  for (const value of prompt.answers.values()) {
    bytes += Buffer.byteLength(value, 'utf8')
  }
  for (const decision of prompt.offeredDecisions ?? []) {
    bytes += Buffer.byteLength(decision, 'utf8')
  }
  return bytes + (prompt.formBytes ?? 0)
}

/** Stable per-app-server elicitation fence when running over a kept daemon relay. */
export const codexMcpElicitationRelayFence = (relayId: string): string => `relay:${relayId}`

/** Fence elicitation request ids per app-server instance: relay id while kept, random otherwise. */
export function codexMcpElicitationItemId(
  requestId: number | string,
  fence: string,
  turnId: string | null,
  supported: boolean
): string | null {
  // Turn-less elicitations escape turn stop and cleanup, so they keep the safe decline.
  return supported && turnId ? `mcp-elicitation:${fence}:${requestId}` : null
}

export function codexPromptTurnIdentity(turnId: string): {
  turnId: string | null
  turnIdDigest?: string
} {
  return turnId.length <= AGENT_SESSION_ID_MAX_LENGTH
    ? { turnId }
    : { turnId: null, turnIdDigest: digestPayload(turnId) }
}

export function codexPromptMatchesTurn(
  prompt: Pick<CodexPromptRegistryEntryBounds, 'turnId' | 'turnIdDigest'>,
  turnId: string
): boolean {
  return prompt.turnId === turnId || prompt.turnIdDigest === digestPayload(turnId)
}

export function codexJournalPromptIdPart(value: string): string {
  if (Buffer.byteLength(value, 'utf8') <= CODEX_JOURNAL_PROMPT_ID_COMPONENT_MAX_BYTES) {
    return value
  }
  const suffix = `#${digestPayload(value).slice(0, 32)}`
  const bounded = boundPayload(value, {
    inlineHeadBytes: CODEX_JOURNAL_PROMPT_ID_COMPONENT_MAX_BYTES - suffix.length
  })
  return `${bounded.head}${suffix}`
}

export function encodeCodexJournalQuestionOptionId(questionId: string, answer: string): string {
  const exact = `${encodeURIComponent(questionId)}:${encodeURIComponent(answer)}`
  if (Buffer.byteLength(exact, 'utf8') <= CODEX_JOURNAL_PROMPT_OPTION_ID_MAX_BYTES) {
    return exact
  }
  const bounded = `${encodeURIComponent(codexJournalPromptIdPart(questionId))}:${encodeURIComponent(codexJournalPromptIdPart(answer))}`
  if (Buffer.byteLength(bounded, 'utf8') <= CODEX_JOURNAL_PROMPT_OPTION_ID_MAX_BYTES) {
    return bounded
  }
  return `#${digestPayload(questionId).slice(0, 32)}:#${digestPayload(answer).slice(0, 32)}`
}

export const CODEX_USER_INPUT_LIMIT_REFUSAL =
  'Orca shows at most 64 questions, each with question text and at most 64 options; ask again within those limits.'

/** True when the card would leave out a question or option; Codex's one reply needs every question answered. */
export function codexUserInputExceedsCard(params: unknown): boolean {
  const questions = readRecord(params).questions
  if (!Array.isArray(questions)) {
    return false
  }
  if (questions.length > CODEX_PROMPT_MAX_QUESTIONS) {
    return true
  }
  return questions.some((entry) => {
    const question = readRecord(entry)
    if (!readString(question, 'id')) {
      return false
    }
    if (!readString(question, 'question') && !readString(question, 'header')) {
      return true
    }
    const options = Array.isArray(question.options) ? question.options : []
    let labelled = 0
    for (const option of options) {
      if (
        readString(readRecord(option), 'label') &&
        ++labelled > CODEX_PROMPT_MAX_QUESTION_OPTIONS
      ) {
        return true
      }
    }
    return false
  })
}

export function readQuestionIds(params: unknown): string[] | null {
  const questions = (params as { questions?: unknown } | null)?.questions
  if (!Array.isArray(questions)) {
    return []
  }
  const ids: string[] = []
  let bytes = 0
  for (const question of questions) {
    const id = (question as { id?: unknown })?.id
    if (typeof id !== 'string' || id.length === 0) {
      continue
    }
    if (ids.length >= CODEX_PROMPT_MAX_QUESTIONS) {
      return null
    }
    bytes += Buffer.byteLength(id, 'utf8')
    if (bytes > CODEX_PROMPT_MAX_QUESTION_BYTES) {
      return null
    }
    ids.push(id)
  }
  return ids
}

export function readQuestionOptionAnswers(
  params: unknown
): Map<string, { questionId: string; answer: string }> | null {
  const questions = (params as { questions?: unknown } | null)?.questions
  const answers = new Map<string, { questionId: string; answer: string }>()
  if (!Array.isArray(questions)) {
    return answers
  }
  let optionCount = 0
  let optionBytes = 0
  for (const entry of questions) {
    const question = typeof entry === 'object' && entry !== null ? entry : {}
    const questionId = (question as { id?: unknown }).id
    const options = (question as { options?: unknown }).options
    if (typeof questionId !== 'string' || !Array.isArray(options)) {
      continue
    }
    for (const option of options) {
      const record = typeof option === 'object' && option !== null ? option : {}
      const label = (record as { label?: unknown }).label
      if (typeof label !== 'string' || label.length === 0) {
        continue
      }
      if (++optionCount > CODEX_PROMPT_MAX_OPTIONS) {
        return null
      }
      optionBytes += Buffer.byteLength(questionId, 'utf8') + Buffer.byteLength(label, 'utf8')
      if (optionBytes > CODEX_PROMPT_MAX_OPTION_BYTES) {
        return null
      }
      answers.set(encodeCodexJournalQuestionOptionId(questionId, label), {
        questionId,
        answer: label
      })
    }
  }
  return answers
}

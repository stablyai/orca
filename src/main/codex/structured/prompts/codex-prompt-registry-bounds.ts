import {
  boundPayload,
  digestPayload
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { AGENT_SESSION_ID_MAX_LENGTH } from '../../../../shared/agent-session/agent-session-wire'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { AcpRequestPresentation } from '../../../acp/acp-dialects/acp-dialect'
import {
  isCodexMcpToolApproval,
  type CodexMcpToolApprovalDecision
} from './codex-mcp-tool-approval'

export type CodexPendingPrompt = {
  requestId: number | string
  method: string
  threadId: string
  turnId: string | null
  /** Oversized turn IDs stay comparable within the registry byte cap. */
  turnIdDigest?: string
  codexItemId: string
  /** Prefer approvalId for repeated requests from one tool item. */
  promptKey: string
  questionIds: readonly string[]
  questionIdAliases: ReadonlyMap<string, string>
  optionAnswers: ReadonlyMap<string, { questionId: string; answer: string }>
  answers: Map<string, string>
  /** Set when the request limits the decisions, so an unoffered one is refused. */
  offeredDecisions?: readonly CodexMcpToolApprovalDecision[]
  /** Set for an MCP server's form: turns the card's answers into Codex's reply. */
  formReply?: AcpRequestPresentation['reply']
  formBytes?: number
}

export type CodexAbandonedCommand = { threadId: string; itemId: string }
export type CodexPromptClaim = { readonly itemId: string; readonly prompt: CodexPendingPrompt }

export const CODEX_COMMAND_APPROVAL_METHOD = 'item/commandExecution/requestApproval'
export const CODEX_FILE_CHANGE_APPROVAL_METHOD = 'item/fileChange/requestApproval'
export const CODEX_USER_INPUT_METHOD = 'item/tool/requestUserInput'
export const CODEX_MCP_ELICITATION_METHOD = 'mcpServer/elicitation/request'

export function isCodexPromptMethod(method: string): boolean {
  return (
    method === CODEX_COMMAND_APPROVAL_METHOD ||
    method === CODEX_FILE_CHANGE_APPROVAL_METHOD ||
    method === CODEX_USER_INPUT_METHOD ||
    method === CODEX_MCP_ELICITATION_METHOD
  )
}

export function codexPromptRequestKey(requestId: number | string): string {
  return `${typeof requestId}:${requestId}`
}

/** A fresh registry id fences elicitation request ids reused after app-server restart. */
export function readCodexPromptItemId(
  request: { id: number | string; method: string; params: unknown },
  registryId: string,
  isForm: boolean
): string | null {
  const params = readRecord(request.params)
  if (request.method === CODEX_MCP_ELICITATION_METHOD) {
    // Turn-less elicitations escape turn stop and cleanup, so they keep the safe decline.
    return (isForm || isCodexMcpToolApproval(request.params)) && readString(params, 'turnId')
      ? `mcp-elicitation:${registryId}:${request.id}`
      : null
  }
  return readString(params, 'itemId')
}

export const CODEX_JOURNAL_PROMPT_ID_COMPONENT_MAX_BYTES = 256
export const CODEX_JOURNAL_PROMPT_OPTION_ID_MAX_BYTES = 1024
export const CODEX_PROMPT_MAX_QUESTIONS = 64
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

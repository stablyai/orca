import { isPlainRecord } from '../../validation/plain-record'

const AGENT_SESSION_PROMPT_ANSWER_FIELD_MAX_CHARS = 120

type AgentSessionPromptAnswerProblemKind = 'invalidDate' | 'invalidDateTime' | 'invalidValue'

/** Which form field failed local validation and why, kept as a fact until display. */
export type AgentSessionPromptAnswerProblem = {
  kind: AgentSessionPromptAnswerProblemKind
  field: string
}

function isProblemKind(value: unknown): value is AgentSessionPromptAnswerProblemKind {
  return value === 'invalidDate' || value === 'invalidDateTime' || value === 'invalidValue'
}

function normalizePromptAnswerField(field: string): string {
  const collapsed = field.replace(/\s+/g, ' ').trim()
  const chars = Array.from(collapsed)
  return chars.length <= AGENT_SESSION_PROMPT_ANSWER_FIELD_MAX_CHARS
    ? collapsed
    : `${chars.slice(0, AGENT_SESSION_PROMPT_ANSWER_FIELD_MAX_CHARS - 1).join('')}…`
}

export function readAgentSessionPromptAnswerProblem(
  value: unknown
): AgentSessionPromptAnswerProblem | undefined {
  if (!isPlainRecord(value) || !isProblemKind(value.kind) || typeof value.field !== 'string') {
    return undefined
  }
  const field = normalizePromptAnswerField(value.field)
  return field.length > 0 ? { kind: value.kind, field } : undefined
}

const promptAnswerProblems = new WeakMap<Error, AgentSessionPromptAnswerProblem>()

export function withPromptAnswerProblem<TError extends Error>(
  error: TError,
  problem: AgentSessionPromptAnswerProblem
): TError {
  const normalized = readAgentSessionPromptAnswerProblem(problem)
  if (normalized) {
    promptAnswerProblems.set(error, normalized)
  }
  return error
}

export function promptAnswerProblemOf(error: unknown): AgentSessionPromptAnswerProblem | undefined {
  return error instanceof Error ? promptAnswerProblems.get(error) : undefined
}

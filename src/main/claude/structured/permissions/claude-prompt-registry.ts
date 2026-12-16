import type {
  ElicitationResult,
  PermissionResult,
  PermissionUpdate
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentJournalApprovalMatchedAskRule,
  AgentJournalApprovalSubject
} from '../../../../shared/agent-session/journal/agent-session-journal-approval-subject'
import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'

/** A tool permission or question answers `canUseTool`; an MCP server's form answers `onElicitation`. */
export type ClaudePromptReply = PermissionResult | ElicitationResult

export function isClaudeElicitationReply(reply: ClaudePromptReply): reply is ElicitationResult {
  return 'action' in reply
}

/** Settles the SDK's `canUseTool` or `onElicitation` promise; `null` writes no provider response. */
export type ClaudePromptSettle = (response: ClaudePromptReply | null) => void

/** Prefix separating MCP elicitation prompt keys from `canUseTool` request IDs. */
export const CLAUDE_MCP_ELICITATION_PROMPT_PREFIX = 'mcp-elicitation:'

/** An MCP server's request for input: the card Orca draws, and how the person's answer reads back.
 *  `reply(null)` is a dismissal. */
export type ClaudeElicitationForm = {
  body: AgentJournalApprovalItem | AgentJournalQuestionItem
  reply: (response: AgentSessionPromptResponse | null) => ElicitationResult
  /** Server name + elicitation ID for URL completion (`elicitation_complete`) correlation. */
  serverName?: string
  elicitationId?: string
}

export type ClaudePromptPresentation = {
  title?: string
  displayName?: string
  description?: string
  decisionReason?: string
  blockedPath?: string
  matchedAskRule?: AgentJournalApprovalMatchedAskRule
  subject?: AgentJournalApprovalSubject
  personOnly?: true
}

export type ClaudePendingPrompt = ClaudePromptPresentation & {
  requestId: string
  promptKey: string
  toolUseId: string
  toolName: string
  kind: 'approval' | 'question'
  input: Record<string, unknown>
  suggestions: PermissionUpdate[]
  questionIds: readonly string[]
  settle: ClaudePromptSettle
  /** The subagent the provider says asked; absent when the session's own agent did. */
  agentId?: string
  /** Present when an MCP server asked, not a tool call. */
  elicitation?: ClaudeElicitationForm
}

export type ClaudeElicitationRegistration = {
  requestId: string
  serverName: string
  form: ClaudeElicitationForm
  settle: ClaudePromptSettle
}

export type ClaudePromptRegistration = ClaudePromptPresentation & {
  requestId: string
  toolName: string
  toolUseId: string
  input: Record<string, unknown>
  suggestions: PermissionUpdate[]
  settle: ClaudePromptSettle
  agentId?: string
}

export type ClaudePromptClaim = {
  readonly itemId: string
  readonly found: { prompt: ClaudePendingPrompt }
}

export function isClaudePromptRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readClaudePromptString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

export function claudePromptQuestions(input: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(input.questions) ? input.questions.filter(isClaudePromptRecord) : []
}

function questionId(question: Record<string, unknown>, index: number): string {
  return (
    readClaudePromptString(question.question) ??
    readClaudePromptString(question.header) ??
    `question-${index + 1}`
  )
}

/** Session-local callback ownership; none of this state is reconstructed from the transcript. */
export class ClaudePromptRegistry {
  private readonly prompts = new Map<string, ClaudePendingPrompt>()
  private readonly journalBindings = new Map<string, string>()
  private readonly claims = new Map<ClaudePendingPrompt, ClaudePromptClaim>()

  register(registration: ClaudePromptRegistration): ClaudePendingPrompt | null {
    const toolUseId = readClaudePromptString(registration.toolUseId)
    const toolName = readClaudePromptString(registration.toolName)
    const input = isClaudePromptRecord(registration.input) ? registration.input : null
    const agentId = readClaudePromptString(registration.agentId)
    if (!toolUseId || !toolName || !input) {
      return null
    }
    const questions = toolName === 'AskUserQuestion' ? claudePromptQuestions(input) : []
    const prompt: ClaudePendingPrompt = {
      requestId: registration.requestId,
      promptKey: registration.requestId,
      toolUseId,
      toolName,
      kind: questions.length > 0 ? 'question' : 'approval',
      input,
      suggestions: Array.isArray(registration.suggestions) ? registration.suggestions : [],
      ...(registration.title ? { title: registration.title } : {}),
      ...(registration.displayName ? { displayName: registration.displayName } : {}),
      ...(registration.description ? { description: registration.description } : {}),
      ...(registration.decisionReason ? { decisionReason: registration.decisionReason } : {}),
      ...(registration.blockedPath ? { blockedPath: registration.blockedPath } : {}),
      ...(registration.matchedAskRule ? { matchedAskRule: registration.matchedAskRule } : {}),
      ...(registration.subject ? { subject: registration.subject } : {}),
      ...(registration.personOnly ? { personOnly: true } : {}),
      questionIds: questions.map(questionId),
      settle: registration.settle,
      ...(agentId ? { agentId } : {})
    }
    this.prompts.set(prompt.promptKey, prompt)
    return prompt
  }

  /** An MCP form has no tool call; its request ID stands in for one, which no subagent owns. */
  registerElicitation(registration: ClaudeElicitationRegistration): ClaudePendingPrompt | null {
    const requestId = readClaudePromptString(registration.requestId)
    if (!requestId) {
      return null
    }
    const promptKey = `${CLAUDE_MCP_ELICITATION_PROMPT_PREFIX}${requestId}`
    const prompt: ClaudePendingPrompt = {
      requestId,
      promptKey,
      toolUseId: promptKey,
      toolName: `mcp__${registration.serverName}`,
      kind: registration.form.body.kind,
      input: {},
      suggestions: [],
      questionIds: [],
      settle: registration.settle,
      elicitation: registration.form
    }
    this.prompts.set(prompt.promptKey, prompt)
    return prompt
  }

  awaitsAnswer(promptKey: string): boolean {
    const prompt = this.prompts.get(promptKey)
    return prompt !== undefined && !this.claims.has(prompt)
  }

  awaitsTool(toolUseId: string): boolean {
    return [...this.prompts.values()].some(
      (prompt) => prompt.toolUseId === toolUseId && !this.claims.has(prompt)
    )
  }

  /** Prevent abort and answer from settling the same pending request twice. */
  forgetIfPending(prompt: ClaudePendingPrompt): boolean {
    if (!this.prompts.has(prompt.promptKey)) {
      return false
    }
    this.forget(prompt)
    return true
  }

  bindJournalItemId(journalItemId: string, promptKey: string): void {
    this.journalBindings.set(journalItemId, promptKey)
  }

  find(itemId: string): { prompt: ClaudePendingPrompt } | null {
    const promptKey = this.journalBindings.get(itemId)
    const prompt = this.prompts.get(promptKey ?? itemId)
    return prompt ? { prompt } : null
  }

  claim(itemId: string, kind?: 'approval' | 'question'): ClaudePromptClaim | null {
    const found = this.find(itemId)
    if (!found || this.claims.has(found.prompt) || (kind && found.prompt.kind !== kind)) {
      return null
    }
    const claim = { itemId, found }
    this.claims.set(found.prompt, claim)
    return claim
  }

  ownsClaim(claim: ClaudePromptClaim): boolean {
    return (
      this.claims.get(claim.found.prompt) === claim &&
      this.find(claim.itemId)?.prompt === claim.found.prompt
    )
  }

  releaseClaim(claim: ClaudePromptClaim): void {
    if (this.claims.get(claim.found.prompt) === claim) {
      this.claims.delete(claim.found.prompt)
    }
  }

  cancel(requestId: string): ClaudePendingPrompt | null {
    const prompt = this.prompts.get(requestId) ?? null
    if (prompt) {
      this.forget(prompt)
    }
    return prompt
  }

  forget(prompt: ClaudePendingPrompt): void {
    this.claims.delete(prompt)
    this.prompts.delete(prompt.promptKey)
    for (const [itemId, promptKey] of this.journalBindings) {
      if (promptKey === prompt.promptKey) {
        this.journalBindings.delete(itemId)
      }
    }
  }

  clear(): ClaudePendingPrompt[] {
    const pending = [...this.prompts.values()]
    this.prompts.clear()
    this.journalBindings.clear()
    this.claims.clear()
    return pending
  }
}

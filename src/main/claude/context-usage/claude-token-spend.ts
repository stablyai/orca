import type { AgentSessionTokenUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentTokenSpend } from '#shared/agent-session/agent-token-spend'
import { claudeRecord, claudeText } from '../structured/journal/claude-structured-item-translation'
import { isRootClaudeFrame } from '../structured/turns/claude-turn-opening'
import { claudeTokenUsage, positiveCount } from './claude-context-usage'

type Fields = Record<string, unknown>
type CountedResponse = { id: string | null; usage: AgentSessionTokenUsage | null; open: boolean }
type ScopeResponses = { current?: CountedResponse; previous?: CountedResponse }

/** Tokens each response adds, subagents included. One response repeats its usage over several frames. */
export class ClaudeTokenSpend {
  // Per agent, not per ID: gateways reuse an ID for later responses.
  private readonly scopes = new Map<string, ScopeResponses>()

  observe(message: Fields, from?: AgentTokenSpend['from']): AgentTokenSpend | null {
    const tokens = this.streamed(message)
    const sessionTotal = claudeSessionTokens(message)
    return tokens > 0 || sessionTotal > 0
      ? { tokens, ...(sessionTotal ? { sessionTotal } : {}), ...(from ? { from } : {}) }
      : null
  }

  private streamed(message: Fields): number {
    const key = claudeText(message.parent_tool_use_id) ?? ''
    if (message.type === 'assistant') {
      const response = claudeRecord(message.message)
      return this.add(this.responseOf(this.scope(key), claudeText(response?.id)), response?.usage)
    }
    if (message.type !== 'stream_event') {
      return 0
    }
    const event = claudeRecord(message.event)
    const scope = this.scope(key)
    if (event?.type === 'message_start') {
      const response = claudeRecord(event.message)
      scope.previous = scope.current
      scope.current = { id: claudeText(response?.id), usage: null, open: true }
      return this.add(scope.current, response?.usage)
    }
    if (event?.type === 'message_delta' && scope.current?.open) {
      return this.add(scope.current, event.usage)
    }
    if (event?.type === 'message_stop' && scope.current) {
      scope.current.open = false
    }
    return 0
  }

  private scope(key: string): ScopeResponses {
    const known = this.scopes.get(key)
    if (known) {
      return known
    }
    const scope: ScopeResponses = {}
    this.scopes.set(key, scope)
    return scope
  }

  /** The response a whole-message frame repeats, or a new one when nothing streamed it. */
  private responseOf(scope: ScopeResponses, id: string | null): CountedResponse | null {
    if (!id) {
      return null
    }
    const known = [scope.current, scope.previous].find((response) => response?.id === id)
    if (known) {
      return known
    }
    const response: CountedResponse = { id, usage: null, open: false }
    if (scope.current?.open) {
      scope.previous = response
    } else {
      scope.previous = scope.current
      scope.current = response
    }
    return response
  }

  private add(response: CountedResponse | null, value: unknown): number {
    const usage = claudeTokenUsage(value)
    if (!response || !usage) {
      return 0
    }
    const before = response.usage
    response.usage = before
      ? {
          inputTokens: Math.max(before.inputTokens, usage.inputTokens),
          cacheCreationInputTokens: Math.max(
            before.cacheCreationInputTokens,
            usage.cacheCreationInputTokens
          ),
          cacheReadInputTokens: Math.max(before.cacheReadInputTokens, usage.cacheReadInputTokens),
          outputTokens: Math.max(before.outputTokens, usage.outputTokens)
        }
      : usage
    return total(response.usage) - (before ? total(before) : 0)
  }
}

/** A result's total for the session, a resumed one's earlier turns and Workflow agents included. */
function claudeSessionTokens(message: Fields): number {
  if (message.type !== 'result' || !isRootClaudeFrame(message)) {
    return 0
  }
  return Object.values(claudeRecord(message.modelUsage) ?? {}).reduce<number>((sum, value) => {
    const usage = claudeRecord(value)
    return (
      sum +
      positiveCount(usage?.inputTokens) +
      positiveCount(usage?.cacheCreationInputTokens) +
      positiveCount(usage?.cacheReadInputTokens) +
      positiveCount(usage?.outputTokens)
    )
  }, 0)
}

function total(usage: AgentSessionTokenUsage): number {
  return (
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens +
    usage.outputTokens
  )
}

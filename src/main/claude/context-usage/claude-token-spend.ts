import type { AgentSessionTokenUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { claudeRecord, claudeText } from '../structured/journal/claude-structured-item-translation'
import { claudeTokenUsage } from './claude-context-usage'

type Fields = Record<string, unknown>
const MAX_TRACKED_RESPONSES = 64

/** Tokens each response adds, subagents included. One response repeats its usage over several frames. */
export class ClaudeTokenSpend {
  private readonly counted = new Map<string, AgentSessionTokenUsage>()
  private readonly streaming = new Map<string, string>()

  observe(message: Fields): number {
    if (message.type === 'assistant') {
      const response = claudeRecord(message.message)
      return this.add(claudeText(response?.id), response?.usage)
    }
    if (message.type !== 'stream_event') {
      return 0
    }
    const event = claudeRecord(message.event)
    const scope = claudeText(message.parent_tool_use_id) ?? ''
    if (event?.type === 'message_start') {
      const response = claudeRecord(event.message)
      const id = claudeText(response?.id)
      if (id) {
        this.streaming.set(scope, id)
      }
      return this.add(id, response?.usage)
    }
    if (event?.type === 'message_delta') {
      return this.add(this.streaming.get(scope) ?? null, event.usage)
    }
    if (event?.type === 'message_stop') {
      this.streaming.delete(scope)
    }
    return 0
  }

  private add(id: string | null, value: unknown): number {
    const usage = claudeTokenUsage(value)
    if (!id || !usage) {
      return 0
    }
    const before = this.counted.get(id)
    const next = before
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
    this.counted.delete(id)
    this.counted.set(id, next)
    if (this.counted.size > MAX_TRACKED_RESPONSES) {
      const [oldest] = this.counted.keys()
      this.counted.delete(oldest)
    }
    return total(next) - (before ? total(before) : 0)
  }
}

function total(usage: AgentSessionTokenUsage): number {
  return (
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens +
    usage.outputTokens
  )
}

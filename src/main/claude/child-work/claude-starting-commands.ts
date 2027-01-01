import { isClaudeCommandTool } from '../structured/journal/claude-command-outcome'
import {
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from '../structured/turns/claude-session-state-turn-over'

// Only for a report that never comes; Claude reports a command about 3 s after calling it.
const UNREPORTED_COMMAND_LIMIT_MS = 5_000

/** The lead's commands Claude has called but not reported, so they cannot be moved to the background yet. */
export class ClaudeStartingCommands {
  private readonly limits = new Map<unknown, NodeJS.Timeout>()
  private gate = Promise.withResolvers<void>()

  /** Settles once every one is reported, over or past its limit; undefined when there is none. */
  get settled(): Promise<void> | undefined {
    return this.limits.size > 0 ? this.gate.promise : undefined
  }

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant' && !envelope.parentToolUseId) {
      const commands = claudeToolUses(envelope).filter(isClaudeCommandTool)
      commands.forEach(({ id }) => this.begin(id))
    } else if (message.type === 'result' || claudeSessionStateEndsTurn(message)) {
      this.clear()
    } else if (message.subtype === 'task_started') {
      this.drop(message.tool_use_id)
    } else if (envelope && this.limits.size > 0) {
      claudeToolResults(envelope).forEach(({ toolUseId }) => this.drop(toolUseId))
    }
  }

  /** Again when its approval is answered: only then does it start. */
  begin(id: string): void {
    clearTimeout(this.limits.get(id))
    this.limits.set(id, setTimeout(() => this.drop(id), UNREPORTED_COMMAND_LIMIT_MS).unref())
  }

  clear(): void {
    ;[...this.limits.keys()].forEach((id) => this.drop(id))
  }

  /** It is reported, over, or will not start. */
  drop(id: unknown): void {
    clearTimeout(this.limits.get(id))
    if (this.limits.delete(id) && this.limits.size === 0) {
      this.gate.resolve()
      this.gate = Promise.withResolvers<void>()
    }
  }
}

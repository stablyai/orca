import { isClaudeCommandTool } from '../structured/journal/claude-command-outcome'
import {
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from '../structured/turns/claude-session-state-turn-over'

/** The lead's commands Claude has called but not reported, so they cannot be moved to the background yet. */
export class ClaudeStartingCommands {
  private readonly ids = new Set<unknown>()
  private onReported: ((toolUseId: string) => Promise<void>) | undefined

  get any(): boolean {
    return this.ids.size > 0
  }

  /** Moves each of these commands once Claude reports it. */
  moveWhenReported(move: (toolUseId: string) => Promise<void>): void {
    this.onReported = this.any ? move : undefined
  }

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant' && !envelope.parentToolUseId) {
      const commands = claudeToolUses(envelope).filter(isClaudeCommandTool)
      commands.forEach(({ id }) => this.ids.add(id))
    } else if (message.type === 'result' || claudeSessionStateEndsTurn(message)) {
      this.clear()
    } else if (message.subtype === 'task_started' && typeof message.tool_use_id === 'string') {
      const id = message.tool_use_id
      if (this.onReported && this.ids.has(id) && message.is_backgrounded !== true) {
        // Starting until it is moved, so a message sent meanwhile does not cut it off.
        void this.onReported(id).then(() => this.drop(id))
      } else {
        this.drop(id)
      }
    } else if (envelope && this.any) {
      claudeToolResults(envelope).forEach(({ toolUseId }) => this.drop(toolUseId))
    }
  }

  clear(): void {
    this.ids.clear()
    this.onReported = undefined
  }

  private drop(id: string): void {
    this.ids.delete(id)
    if (!this.any) {
      this.onReported = undefined
    }
  }
}

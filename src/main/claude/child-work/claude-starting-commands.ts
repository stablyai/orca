import { isClaudeCommandTool } from '../structured/journal/claude-command-outcome'
import {
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

/** The lead's commands Claude has called but not yet reported as running, which takes seconds. */
export class ClaudeStartingCommands {
  private readonly ids = new Set<unknown>()
  private next = Promise.withResolvers<void>()

  get any(): boolean {
    return this.ids.size > 0
  }

  /** Settles when one is reported or ends, or the turn does. */
  get changed(): Promise<void> {
    return this.next.promise
  }

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant' && !envelope.parentToolUseId) {
      const commands = claudeToolUses(envelope).filter(isClaudeCommandTool)
      commands.forEach(({ id }) => this.ids.add(id))
    } else if (message.type === 'result') {
      this.clear()
    } else if (this.any) {
      const results = envelope ? claudeToolResults(envelope) : []
      const started = message.subtype === 'task_started' ? [message.tool_use_id] : []
      this.drop([...started, ...results.map(({ toolUseId }) => toolUseId)])
    }
  }

  clear(): void {
    this.drop([...this.ids])
  }

  private drop(ids: unknown[]): void {
    if (ids.filter((id) => this.ids.delete(id)).length > 0) {
      this.next.resolve()
      this.next = Promise.withResolvers<void>()
    }
  }
}

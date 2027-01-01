import { isClaudeCommandTool } from '../structured/journal/claude-command-outcome'
import {
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from '../structured/turns/claude-session-state-turn-over'

/** How far each of the lead's calls is on its way to the background: called, reported, asked to move. */
export class ClaudeForegroundMoves {
  /** Commands called but not reported: Claude cannot move them yet, and `now` makes it drop them. */
  private readonly starting = new Set<unknown>()
  /** True until Claude answers. */
  private readonly asked = new Map<string, boolean>()

  /** Whether any is still to move; `foreground` are the calls Claude has reported. */
  pending(foreground: readonly string[]): boolean {
    return (
      this.starting.size > 0 || foreground.some((id) => !this.asked.has(id) || this.asked.get(id))
    )
  }

  unasked(foreground: readonly string[]): string[] {
    return foreground.filter((id) => !this.asked.has(id))
  }

  async ask(toolUseId: string, move: () => Promise<unknown>): Promise<void> {
    this.asked.set(toolUseId, true)
    try {
      await move()
    } finally {
      this.asked.set(toolUseId, false)
    }
  }

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant' && !envelope.parentToolUseId) {
      const commands = claudeToolUses(envelope).filter(isClaudeCommandTool)
      commands.forEach(({ id }) => this.starting.add(id))
    } else if (message.type === 'result' || claudeSessionStateEndsTurn(message)) {
      this.clear()
    } else if (message.subtype === 'task_started') {
      this.starting.delete(message.tool_use_id)
    } else if (envelope && this.starting.size > 0) {
      claudeToolResults(envelope).forEach(({ toolUseId }) => this.starting.delete(toolUseId))
    }
  }

  clear(): void {
    this.starting.clear()
    this.asked.clear()
  }
}

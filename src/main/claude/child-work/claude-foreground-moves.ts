import { isClaudeCommandTool } from '../structured/journal/claude-command-outcome'
import {
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from '../structured/turns/claude-session-state-turn-over'

type Move = (toolUseId: string) => Promise<void>
type Call = { reported?: true; asked?: true; stopped?: boolean; move?: Move }

/** The lead's commands on their way to the background. Claude cannot move one before it reports it, and
 *  a message sent as `now` makes it drop one. Each ends with its own result, its move or its turn. */
export class ClaudeForegroundMoves {
  private readonly calls = new Map<unknown, Call>()

  pending(): unknown[] {
    return [...this.calls.keys()]
  }

  /** A written message waits for these commands: each is moved once Claude reports it. */
  waitFor(ids: readonly unknown[], move: Move): void {
    for (const id of ids) {
      const call = this.calls.get(id)
      if (call) {
        call.move ??= move
      }
    }
    this.run()
  }

  async ask(toolUseId: string, request: () => Promise<unknown>): Promise<void> {
    const call = this.calls.get(toolUseId)
    if (call) {
      call.asked = true
    }
    try {
      await request()
    } finally {
      this.calls.delete(toolUseId)
    }
  }

  /** A Stop keeps these commands from moving; call the result if Claude refuses it. */
  stop(): () => void {
    const stopped = [...this.calls.values()]
    stopped.forEach((call) => (call.stopped = true))
    return () => {
      stopped.forEach((call) => (call.stopped = false))
      this.run()
    }
  }

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant' && !envelope.parentToolUseId) {
      const commands = claudeToolUses(envelope).filter(isClaudeCommandTool)
      commands.forEach(({ id }) => this.calls.set(id, this.calls.get(id) ?? {}))
    } else if (message.type === 'result' || claudeSessionStateEndsTurn(message)) {
      this.clear()
    } else if (message.subtype === 'task_started') {
      const call = this.calls.get(message.tool_use_id)
      if (call && message.is_backgrounded === true) {
        this.calls.delete(message.tool_use_id)
      } else if (call) {
        call.reported = true
        this.run()
      }
    } else if (envelope && this.calls.size > 0) {
      claudeToolResults(envelope).forEach(({ toolUseId }) => this.calls.delete(toolUseId))
    }
  }

  clear(): void {
    this.calls.clear()
  }

  private run(): void {
    for (const [id, { reported, asked, stopped, move }] of this.calls) {
      if (reported && !asked && !stopped && typeof id === 'string') {
        void move?.(id)
      }
    }
  }
}

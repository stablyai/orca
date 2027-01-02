import {
  claudeRecord,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import { claudeSessionStateEndsTurn } from '../structured/turns/claude-session-state-turn-over'
import { isRootClaudeFrame } from '../structured/turns/claude-turn-opening'

/** Whether the call now runs in the background. */
export type ClaudeWorkMove = (toolUseId: string) => Promise<boolean>

/** One request of the lead's turn and the tools it calls. A message sent as `now` ends it at once: text
 *  stays cut off and a tool loses its result, even one that has not begun. `next` is read once it ends. */
export class ClaudeRunningStep {
  /** The block Claude is writing; a tool call counts from its first input. */
  private writing: 'text' | 'tool' | null = null
  private readonly calls = new Map<unknown, { reported?: true; asked?: true }>()
  private move: ClaudeWorkMove | undefined
  private stopped = false

  /** Whether `now` would lose some of it; a person who presses Send now accepts losing text. */
  wouldLose(acceptsCutText: boolean): boolean {
    return (
      this.calls.size > 0 || this.writing === 'tool' || (this.writing === 'text' && !acceptsCutText)
    )
  }

  /** A written message waits for this step: each call Claude can move goes on in the background. */
  endSooner(move: ClaudeWorkMove): void {
    this.move ??= move
    this.run()
  }

  async ask(toolUseId: string, move: ClaudeWorkMove): Promise<void> {
    const call = this.calls.get(toolUseId)
    if (call) {
      call.asked = true
    }
    if (await move(toolUseId)) {
      this.calls.delete(toolUseId)
    }
  }

  /** A Stop ends the step itself; call the result if Claude refuses it. */
  stop(): () => void {
    this.stopped = true
    return () => {
      this.stopped = false
      this.run()
    }
  }

  /** The step running after this frame. */
  observe(message: Record<string, unknown>): ClaudeRunningStep {
    if (message.type === 'result' || claudeSessionStateEndsTurn(message)) {
      return new ClaudeRunningStep()
    }
    if (message.subtype === 'task_started') {
      // Claude can move a call only once it reports it.
      const call = this.calls.get(message.tool_use_id)
      if (call && message.is_backgrounded !== true) {
        call.reported = true
        this.run()
      }
    }
    if (!isRootClaudeFrame(message)) {
      return this
    }
    const event = message.type === 'stream_event' ? claudeRecord(message.event) : null
    if (event?.type === 'message_start') {
      return new ClaudeRunningStep()
    }
    if (event?.type === 'content_block_start') {
      const type = claudeRecord(event.content_block)?.type
      const thinks = type === 'thinking' || type === 'redacted_thinking'
      this.writing = thinks ? null : type === 'text' ? 'text' : 'tool'
    } else if (event?.type === 'message_stop') {
      this.writing = null
    }
    const envelope = readClaudeMessageEnvelope(message)
    if (envelope?.role === 'assistant') {
      claudeToolUses(envelope).forEach(({ id }) => this.calls.set(id, this.calls.get(id) ?? {}))
    } else if (envelope) {
      claudeToolResults(envelope).forEach(({ toolUseId }) => this.calls.delete(toolUseId))
    }
    return this
  }

  private run(): void {
    for (const [id, { reported, asked }] of this.calls) {
      if (this.move && !this.stopped && reported && !asked && typeof id === 'string') {
        void this.ask(id, this.move)
      }
    }
  }
}

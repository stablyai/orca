import type { AcpContextReportCommand } from '../acp-dialects/acp-context-report-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'

const OUTPUT_UPDATES = new Set<SessionUpdate['sessionUpdate'] | undefined>([
  undefined,
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan'
])

/** The reply is the text right before the command's answer. Text is held until the next output
 *  or an answer tells which it was, so other output is never lost and no wording leaks. */
export class AcpHiddenContextReport {
  private asking = false
  private held: { text: string; deliver: () => void } | null = null

  get pending(): boolean {
    return this.asking
  }

  begin(): void {
    this.asking = true
  }

  /** The reply, once the command is answered. */
  finish(): string | null {
    const text = this.held?.text ?? null
    this.held = null
    this.asking = false
    return text
  }

  abandon(): void {
    this.asking = false
    this.release()
  }

  /** True when the chat must not show the update now. `replayed` is the command unless the person
   *  typed it: a kept agent replays its reply to an app that never asked, told by its wording. */
  withholds(
    update: SessionUpdate | undefined,
    deliver: () => void,
    replayed?: AcpContextReportCommand
  ): boolean {
    if (!OUTPUT_UPDATES.has(update?.sessionUpdate)) {
      return false
    }
    this.release()
    if (update?.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') {
      return false
    }
    const { text } = update.content
    if (this.asking) {
      this.held = { text, deliver }
      return true
    }
    return replayed !== undefined && replayed.read(text) !== null
  }

  /** Shows held text that was not the reply: other output, or another prompt's answer, came next. */
  release(): void {
    const { held } = this
    this.held = null
    held?.deliver()
  }
}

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

type HeldText = { text: string; deliver: () => void }

/** The reply is the text right before the command's answer. Text is held until the next output
 *  or an answer tells which it was, so other output is never lost and no wording leaks. */
export class AcpHiddenContextReport {
  private asking = false
  private held: HeldText | null = null
  private cancel: (() => void) | null = null

  get pending(): boolean {
    return this.asking
  }

  begin(cancel: () => void): void {
    this.asking = true
    this.cancel = cancel
  }

  /** Call before sending a prompt: the agent runs prompts in order, so a stuck command would hold
   *  it up. Never cancels after that, as it would stop the prompt instead. */
  makeWay(): void {
    const { cancel } = this
    this.cancel = null
    cancel?.()
  }

  /** The text held when the command was answered. */
  finish(): HeldText | null {
    const { held } = this
    this.held = null
    this.asking = false
    this.cancel = null
    return held
  }

  abandon(): void {
    this.finish()?.deliver()
  }

  /** True when the chat must not show the update now. */
  withholds(
    update: SessionUpdate | undefined,
    deliver: () => void,
    command?: AcpContextReportCommand,
    typed?: 'live' | 'restored'
  ): boolean {
    if (!OUTPUT_UPDATES.has(update?.sessionUpdate)) {
      return false
    }
    const text =
      update?.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
        ? update.content.text
        : undefined
    if (!this.asking && text !== undefined && typed !== 'live' && command?.read(text)) {
      // A kept agent can replay an automatic report just before the typed one.
      // The manual prompt's answer releases only the last complete report.
      if (typed === 'restored') {
        this.held = { text, deliver }
      }
      return true
    }
    this.release()
    if (!this.asking || text === undefined) {
      return false
    }
    this.held = { text, deliver }
    return true
  }

  /** Shows held text that was not the reply: other output, or another prompt's answer, came next. */
  release(): void {
    const { held } = this
    this.held = null
    held?.deliver()
  }
}

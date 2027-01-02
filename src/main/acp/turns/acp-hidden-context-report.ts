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

type HeldText = { text: string; deliver: () => void; restored?: AcpContextReportCommand }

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

  /** True when the chat must not show the update now. `replayed` is only supplied while a kept
   *  agent may still deliver output from an earlier app's prompt. */
  withholds(
    update: SessionUpdate | undefined,
    deliver: () => void,
    replayed?: AcpContextReportCommand,
    restored = false
  ): boolean {
    if (!OUTPUT_UPDATES.has(update?.sessionUpdate)) {
      return false
    }
    const text =
      update?.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
        ? update.content.text
        : undefined
    if (!this.asking) {
      // A kept agent can replay an automatic report just before the typed one.
      // Keep the reader through command updates and pass echoes through until the prompt settles.
      const reader = this.held?.restored ?? replayed
      if (text === undefined || !reader?.read(text)) {
        return false
      }
      if (restored || this.held?.restored) {
        this.held = { text, deliver, restored: reader }
      }
      return true
    }
    this.release()
    if (text === undefined) {
      return false
    }
    this.held = { text, deliver }
    return true
  }

  /** Releases other output during a live query, or the last complete report for a restored prompt. */
  release(): void {
    const { held } = this
    this.held = null
    held?.deliver()
  }
}

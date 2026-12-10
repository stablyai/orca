import type { SessionUpdate } from '../generated/acp-protocol.generated'

/** Where an agent whose `usage_update` closes each model step reads a prompt sent mid-turn: at its
 *  next step, after the step in progress and the tool calls that step asked for. */
export class AcpSteerReadPoint {
  private generating = true
  /** A step with no output did not run: a session's first prompt reports usage before it starts. */
  private output = false
  /** The last step's running calls; an older one still running is background work. */
  private readonly calls = new Set<string>()
  /** Null: no steer waits. 'reached': the agent is past this group's point, which never re-arms. */
  private waitsFor: 'step-end' | 'next-step' | 'reached' | null = null

  get reached(): boolean {
    return this.waitsFor === null || this.waitsFor === 'reached'
  }

  promptStarted(): void {
    this.generating = true
    this.output = false
    this.calls.clear()
    this.waitsFor = null
  }

  /** The first steer waiting sets the point; the agent reads later ones with it, never later. A
   *  steer with none waiting before it (the rest refused or released) sets it afresh. */
  steerSent(first: boolean): void {
    if (first || this.waitsFor === null) {
      // A step's calls arrive after its usage, so a step just ended may still have some to come.
      this.waitsFor = this.generating ? 'step-end' : 'next-step'
    }
  }

  /** True when this update is the first to show the agent past the read point. */
  observe(update: SessionUpdate): boolean {
    const kind = update.sessionUpdate
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.observeCall(update)
      return false
    }
    if (kind === 'usage_update') {
      if (!this.output) {
        return false
      }
      this.output = false
      this.generating = false
      this.calls.clear()
      if (this.waitsFor === 'step-end') {
        this.waitsFor = 'next-step'
        return false
      }
      // A step that only calls tools streams nothing before its usage.
      return this.reach()
    }
    const streams =
      (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') &&
      !(update.content.type === 'text' && update.content.text.trim() === '')
    if (!streams) {
      return false
    }
    this.generating = true
    this.output = true
    return this.waitsFor === 'next-step' && this.reach()
  }

  private observeCall(
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
  ): void {
    this.output = true
    const starts = update.sessionUpdate === 'tool_call'
    if (update.status === 'completed' || update.status === 'failed') {
      // With its last call done, the agent starts its next step.
      if ((this.calls.delete(update.toolCallId) || starts) && this.calls.size === 0) {
        this.generating = true
      }
    } else if (starts) {
      this.calls.add(update.toolCallId)
      this.generating = false
    }
  }

  private reach(): boolean {
    if (this.waitsFor === null || this.waitsFor === 'reached') {
      return false
    }
    this.waitsFor = 'reached'
    return true
  }
}

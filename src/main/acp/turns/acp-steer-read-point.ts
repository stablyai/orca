import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { hasStructuredPlanSteps } from '../timeline/acp-plan-update'

/** A card that asks the person something, or a permission for a tool call. */
export type AcpSteerReadRequest = { kind: 'question' } | { kind: 'permission'; toolCallId: string }

/** Where an agent whose `usage_update` closes each model step reads a prompt sent mid-turn: at its
 *  next step. That step shows itself by its first output: text, a thought, a tool call not seen
 *  before, a plan, or a card asking for permission or an answer. A step's tool calls arrive just
 *  after its `usage_update`, so a steer sent while one streams can release at such a call. */
export class AcpSteerReadPoint {
  /** The agent may be in a model step a steer sent now missed. True from the prompt's start until
   *  it shows a step end: a usage_update closing a step with output, or the step's first tool call.
   *  So a steer sent before any step end waits a whole step and is never anchored at once. False
   *  while the step's tool calls run; true again once they finish or it streams. */
  private generating = true
  /** A step with no output did not run: a session's first prompt reports usage before it starts. */
  private output = false
  /** Output since the last step end, so the reply is open. */
  private replyOpen = false
  /** Text was the last stream, with no release since: a steer sent now is read at once. */
  private text = false
  /** A step with output ended, and no text or thought has streamed since: whatever its tool calls
   *  do, a steer sent now is read at the next output. */
  private quiet = false
  /** The last step's running calls; an older one still running is background work. */
  private readonly calls = new Set<string>()
  /** This prompt's tool calls still running: a later update of one is not new output. Bounded by
   *  the calls running at once, across every group a steer chain promotes. */
  private readonly seen = new Set<string>()
  /** 'held': the step in progress may predate the steers; 'anchored': the next output reads them. */
  private point: 'none' | 'held' | 'anchored' | 'reached' = 'none'

  get reached(): boolean {
    return this.point === 'none' || this.point === 'reached'
  }

  promptStarted(): void {
    this.generating = true
    this.output = false
    this.replyOpen = false
    this.text = false
    this.quiet = false
    this.calls.clear()
    this.seen.clear()
    this.point = 'none'
  }

  /** Tool calls running, for tests that bound it. */
  get runningCalls(): number {
    return this.seen.size
  }

  /** No steer waits any longer: released, refused, settled by a Stop, or ended. */
  cleared(): void {
    this.point = 'none'
  }

  /** The first steer waiting sets the point; the agent reads later ones with it, never later. A
   *  steer with none waiting before it sets it afresh. 'reached' at once when it is sent between
   *  steps after assistant text, with nothing streamed since: `reached` then lets the held answer
   *  of the running prompt end its turn. */
  steerSent(first: boolean): void {
    if (first || this.point === 'none') {
      const midStep = this.generating && !this.quiet
      this.point = !this.replyOpen && this.text ? 'reached' : midStep ? 'held' : 'anchored'
    }
  }

  /** True when this update or card is the first to show the agent past the read point. */
  observe(update: SessionUpdate | AcpSteerReadRequest): boolean {
    if (!('sessionUpdate' in update)) {
      return this.observeRequest(update)
    }
    const kind = update.sessionUpdate
    if (kind === 'usage_update') {
      if (this.output) {
        this.output = false
        this.generating = false
        this.replyOpen = false
        this.quiet = true
        this.calls.clear()
        if (this.point === 'held') {
          this.point = 'anchored'
        }
      }
      return false
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      return this.observeCall(update)
    }
    const streams =
      (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') &&
      !(update.content.type === 'text' && update.content.text.trim() === '')
    const plans = kind === 'plan' || (kind === 'plan_update' && hasStructuredPlanSteps(update))
    if (!streams && !plans) {
      return false
    }
    const released = this.outputSeen()
    this.generating = this.generating || streams
    this.quiet = this.quiet && !streams
    this.text = streams ? kind === 'agent_message_chunk' : this.text
    return released
  }

  /** A question card always shows a new step; a permission card does for a call not seen yet. */
  private observeRequest(request: AcpSteerReadRequest): boolean {
    if (request.kind === 'permission') {
      if (this.seen.has(request.toolCallId)) {
        return false
      }
      this.seen.add(request.toolCallId)
    }
    return this.outputSeen()
  }

  private observeCall(
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
  ): boolean {
    this.output = true
    const id = update.toolCallId
    const starts = update.sessionUpdate === 'tool_call'
    const unseen = !this.seen.has(id)
    const done = update.status === 'completed' || update.status === 'failed'
    this.seen[done ? 'delete' : 'add'](id)
    if (done) {
      // With its last call done, the agent starts its next step.
      if ((this.calls.delete(id) || starts) && this.calls.size === 0) {
        this.generating = true
      }
    } else if (starts) {
      this.calls.add(id)
      if (this.point === 'held' && unseen && this.generating) {
        // A step's calls follow its end, even one whose usage came before any output.
        this.point = 'anchored'
        this.generating = false
        this.replyOpen = true
        return false
      }
      this.generating = false
    }
    // A known call's update, or the late end of one no longer running, is no new step.
    if (!unseen || (done && !starts)) {
      return false
    }
    return this.outputSeen()
  }

  private outputSeen(): boolean {
    this.output = true
    this.replyOpen = true
    if (this.point !== 'anchored') {
      return false
    }
    this.point = 'reached'
    this.text = false
    return true
  }
}

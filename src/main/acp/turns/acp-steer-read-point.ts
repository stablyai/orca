import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { hasStructuredPlanSteps } from '../timeline/acp-plan-update'

/** A card that asks the person something, or a permission for a tool call. */
export type AcpSteerReadRequest =
  | { kind: 'question'; toolCallId?: string }
  | { kind: 'permission'; toolCallId: string }

/** Where an agent whose `usage_update` closes each model step reads a prompt sent mid-turn: at its
 *  next step. That step shows itself by its first output: text, a thought, a tool call not seen
 *  before, a plan, or a card asking for permission or an answer. A step's tool calls arrive just
 *  after its `usage_update`, so those of a step the steer missed do not show the next one. */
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
  /** Tool calls starting now belong to a step the waiting steers missed, such as a worker's report. */
  private missedCalls = false
  /** Set when `steerSent` marked `reached` right after a text step's `usage_update`, before seeing
   *  whether that step also emits a tool call (pre-tool narration). */
  private reachedAfterText = false
  /** Whether the in-flight steer took the after-text branch (restored on refusal). */
  private afterTextBeforeSteer = false
  /** A background call completion or `user_message_chunk` opened a wakeup step. */
  private wakeupOpen = false
  /** A wakeup arrived while the current step was still generating and had not closed on `usage_update`. */
  private pendingWakeup = false
  /** The last step's running calls; an older one still running is background work. */
  private readonly calls = new Set<string>()
  /** This prompt's running tool calls, added only at a start, so bounded by those running. */
  private readonly seen = new Set<string>()
  /** Tool calls started in an earlier step that are still running (kept separate from `seen` so
   *  interactive permission/question requests never look like prior-step background calls). */
  private readonly priorStepCalls = new Set<string>()
  /** A model step with output closed on `usage_update` and no new output, call, wakeup, or steer followed. */
  private boundaryReady = false
  /** Whether a model-step boundary was open right before the current steer was sent (restored on refusal). */
  private boundaryBeforeSteer = false
  /** 'held': the step in progress may predate the steers; 'anchored': the next output reads them. */
  private point: 'none' | 'held' | 'anchored' | 'reached' = 'none'

  get reached(): boolean {
    return this.point === 'none' || this.point === 'reached'
  }

  /** True after a model step with output closed on `usage_update` with no text, thought, tool call,
   *  wakeup, or steer starting a new step since. */
  get atQueueBoundary(): boolean {
    return this.boundaryReady && !this.replyOpen && !this.generating && this.calls.size === 0
  }

  /** True when the prompt has at least one tool call started in an earlier step still open
   *  (e.g., a backgrounded command or live `schedule` timer keeping `session/prompt` open). */
  get hasPriorStepRunningCall(): boolean {
    return this.priorStepCalls.size > 0
  }

  promptStarted(): void {
    this.generating = true
    this.output = false
    this.replyOpen = false
    this.text = false
    this.missedCalls = false
    this.reachedAfterText = false
    this.afterTextBeforeSteer = false
    this.wakeupOpen = false
    this.pendingWakeup = false
    this.boundaryReady = false
    this.boundaryBeforeSteer = false
    this.calls.clear()
    this.seen.clear()
    this.priorStepCalls.clear()
    this.point = 'none'
  }

  /** Tool calls running, for tests that bound it. */
  get runningCalls(): number {
    return this.seen.size
  }

  /** No steer waits any longer: released, refused, settled by a Stop, or ended. */
  cleared(): void {
    this.point = 'none'
    this.reachedAfterText = false
  }

  /** The first steer waiting sets the point; the agent reads later ones with it, never later. A
   *  steer with none waiting before it sets it afresh. 'reached' at once when it is sent between
   *  steps after assistant text, with nothing streamed since: `reached` then lets the held answer
   *  of the running prompt end its turn. */
  steerSent(first: boolean): void {
    if (first || this.point === 'none') {
      const afterText = !this.replyOpen && this.text
      this.point = afterText ? 'reached' : this.generating ? 'held' : 'anchored'
      this.missedCalls = true
      this.reachedAfterText = afterText
      this.afterTextBeforeSteer = afterText
      this.boundaryBeforeSteer = this.boundaryReady
      this.boundaryReady = false
      if (afterText) {
        // The idle agent starts a new step for this steer, so a follow-up steer waits for it.
        this.generating = true
        this.wakeupOpen = true
        this.text = false
      }
    }
  }

  /** Restores a consumed boundary when the only in-flight steer was refused before starting a step. */
  restoreBoundaryAfterRefusal(): void {
    if (this.boundaryBeforeSteer) {
      this.boundaryReady = true
      this.boundaryBeforeSteer = false
    }
    if (this.afterTextBeforeSteer) {
      this.generating = false
      this.wakeupOpen = false
      this.text = true
      this.afterTextBeforeSteer = false
    }
  }

  /** True when this update or card is the first to show the agent past the read point. */
  observe(update: SessionUpdate | AcpSteerReadRequest): boolean {
    if (!('sessionUpdate' in update)) {
      return this.observeRequest(update)
    }
    const kind = update.sessionUpdate
    if (kind === 'usage_update') {
      this.reachedAfterText = false
      if (this.point === 'anchored' || this.point === 'reached') {
        this.missedCalls = false
      }
      if (this.output || this.wakeupOpen) {
        this.output = false
        this.wakeupOpen = false
        this.replyOpen = false
        for (const id of this.calls) {
          this.priorStepCalls.add(id)
        }
        this.calls.clear()
        if (this.point === 'held') {
          this.point = 'anchored'
        }
        if (this.pendingWakeup) {
          this.pendingWakeup = false
          this.wakeupOpen = true
          this.generating = true
          this.text = false
          this.boundaryReady = false
          this.boundaryBeforeSteer = false
        } else {
          this.generating = false
          const open = this.point === 'none' || this.point === 'reached'
          this.boundaryReady = open
          this.boundaryBeforeSteer = !open
        }
        this.afterTextBeforeSteer = false
      }
      return false
    }
    if (kind === 'user_message_chunk') {
      // A background task / timer wakeup delivered inside the open prompt starts a new model step.
      this.noteWakeup()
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
    this.text = streams ? kind === 'agent_message_chunk' : this.text
    return released
  }

  /** A card shows a new step unless its tool call was already seen in the current prompt. */
  private observeRequest(request: AcpSteerReadRequest): boolean {
    if (request.toolCallId !== undefined) {
      if (this.seen.has(request.toolCallId)) {
        return false
      }
      this.seen.add(request.toolCallId)
    }
    this.boundaryReady = false
    this.boundaryBeforeSteer = false
    this.afterTextBeforeSteer = false
    return this.outputSeen()
  }

  private noteWakeup(): void {
    this.boundaryReady = false
    this.boundaryBeforeSteer = false
    this.afterTextBeforeSteer = false
    if (this.output && (this.generating || this.calls.size === 0)) {
      this.pendingWakeup = true
      this.generating = true
      return
    }
    this.text = false
    if (this.calls.size === 0) {
      this.wakeupOpen = true
      this.generating = true
    }
  }

  private observeCall(
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
  ): boolean {
    const id = update.toolCallId
    const starts = update.sessionUpdate === 'tool_call'
    this.output ||= starts || this.calls.has(id)
    const unseen = !this.seen.has(id)
    const done = update.status === 'completed' || update.status === 'failed'
    if (done) {
      this.seen.delete(id)
      const priorDone = this.priorStepCalls.delete(id)
      // With its last call done, the agent starts its next step.
      if ((this.calls.delete(id) || starts) && this.calls.size === 0) {
        this.generating = true
      }
      if (priorDone && update.status === 'completed') {
        this.noteWakeup()
      }
    } else if (starts) {
      this.seen.add(id)
      if (!this.priorStepCalls.has(id)) {
        this.calls.add(id)
        this.boundaryReady = false
        this.boundaryBeforeSteer = false
        this.afterTextBeforeSteer = false
      }
      if (this.point === 'held' && unseen && this.generating) {
        // A step's calls follow its end, even one whose usage came before any output.
        this.point = 'anchored'
        this.generating = false
        this.replyOpen = true
        return false
      }
      this.generating = false
    }
    // Only an unseen call's start is a new step; no update is, nor a late patch of an ended call.
    if (!unseen || !starts) {
      return false
    }
    if (this.reachedAfterText && this.missedCalls) {
      // The text step did not end after all: this call belongs to it, so waiting steers missed it.
      this.point = 'anchored'
      this.reachedAfterText = false
      this.text = false
    }
    return this.outputSeen(!this.missedCalls)
  }

  private outputSeen(showsNextStep = true): boolean {
    this.output = true
    this.replyOpen = true
    this.boundaryReady = false
    this.boundaryBeforeSteer = false
    this.afterTextBeforeSteer = false
    this.reachedAfterText = false
    if (this.point !== 'anchored' || !showsNextStep) {
      return false
    }
    this.point = 'reached'
    this.text = false
    return true
  }
}

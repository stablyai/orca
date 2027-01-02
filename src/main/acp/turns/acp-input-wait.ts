import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

/** A model step's tool calls arrive one by one, so a lone wait may still get company. */
const INPUT_WAIT_SETTLE_MS = 150

/** Tells when the running prompt does nothing but wait for input (see `AcpDialect.inputWait`). */
export class AcpInputWait {
  private call: string | null = null
  private settled = false
  private timer: ReturnType<typeof setTimeout> | undefined
  /** A cancel would also stop the rounds the agent goes on with by itself. */
  private ownRounds: boolean

  constructor(
    private readonly deps: AcpStructuredTurnsDeps,
    private readonly activePrompt: () => AcpTurnSend | undefined,
    private readonly onWaiting: () => void
  ) {
    this.ownRounds = deps.agentKept === true
  }

  get waiting(): boolean {
    return this.settled && this.call === this.waitingCall() && !this.deps.requestsOpen?.()
  }

  observe(update: SessionUpdate | undefined): void {
    if (update?.sessionUpdate === 'tool_call') {
      this.ownRounds ||= this.deps.dialect?.inputWait?.ownRoundTools.includes(update.title) === true
    }
  }

  sync(): void {
    const call = this.waitingCall()
    if (call === this.call) {
      return
    }
    this.clear()
    this.call = call
    if (call !== null) {
      this.timer = setTimeout(() => {
        this.settled = true
        if (this.waiting) {
          this.onWaiting()
        }
      }, INPUT_WAIT_SETTLE_MS)
      this.timer.unref?.()
    }
  }

  clear(): void {
    clearTimeout(this.timer)
    this.call = null
    this.settled = false
  }

  private waitingCall(): string | null {
    const wait = this.deps.dialect?.inputWait
    const prompt = wait && !this.ownRounds ? this.activePrompt() : undefined
    // Whoever waits for this turn's result would take the cut turn as its end.
    if (!wait || !prompt?.unwatched) {
      return null
    }
    const { tools } = this.deps.lane.translator.ownership
    const [call, ...others] = tools.runningIds(acpPromptTurnId(prompt.clientMessageId))
    return call !== undefined &&
      others.length === 0 &&
      tools.callState(call)?.body.name === wait.tool
      ? call
      : null
  }
}

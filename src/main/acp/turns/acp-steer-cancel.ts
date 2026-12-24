import { ACP_STOP_GRACE_MS } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'

/** Tracks cancellation intent separately from the notification write. */
export class AcpSteerCancel<TSend> {
  private state: 'idle' | 'recycling' | 'recycled' = 'idle'
  private active: TSend | null = null
  private activeOutsidePrompt = false
  private cancelWrite: Promise<void> | 'failed' | null = null
  // Why the active cancel was asked for; a cancel for anything but a waiting message wins.
  private reason: AcpPromptCancel = 'steer'
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly deps: AcpStructuredTurnsDeps,
    // A message waits to run once the cancelled prompt ends.
    private readonly waiting: () => boolean,
    // Returns true when cancelling a side-channel turn instead of an ACP prompt.
    private readonly cancelOutsidePrompt: () => boolean = () => false
  ) {}

  is = (state: 'recycling' | 'recycled'): boolean => this.state === state
  isCancelled = (send: TSend): boolean => this.active === send || this.state === 'recycling'

  /** Why the prompt's end was asked for: a Stop wins, else a close or waiting steer, else the active cancel. */
  cause(
    send: TSend,
    stopCancel: Exclude<AcpPromptCancel, 'steer'> | null
  ): AcpPromptCancel | undefined {
    if (stopCancel === 'stop' || (this.isCancelled(send) && this.reason === 'stop')) {
      return 'stop'
    }
    if (stopCancel !== null) {
      return stopCancel
    }
    if (!this.isCancelled(send)) {
      return undefined
    }
    return this.waiting() && this.reason === 'steer'
      ? 'steer'
      : this.reason === 'close'
        ? 'close'
        : 'stop'
  }

  /** A steer's cancel is bounded by the cancel deadline; any other ('stop') is not. */
  request(send: TSend, reason: AcpPromptCancel, stillWaiting: () => boolean, retry = false): void {
    this.reason =
      this.active === send && this.reason === 'stop'
        ? 'stop'
        : this.active === send && this.reason === 'close' && reason === 'steer'
          ? 'close'
          : reason
    if (this.reason !== 'steer') {
      this.clearSteerTimeout()
    }
    if (this.active !== send) {
      this.active = send
      this.activeOutsidePrompt = this.cancelOutsidePrompt()
      if (this.activeOutsidePrompt) {
        // Side-channel turns have their own abort/close ladder; recycling the idle ACP child won't stop them.
        return
      }
      this.armSteerTimeout(stillWaiting)
      this.writeCancel(send)
    } else if (!this.activeOutsidePrompt) {
      this.armSteerTimeout(stillWaiting)
      const steerAfterStop = reason === 'steer' && this.reason === 'stop'
      if (
        this.cancelWrite === 'failed' ||
        (this.cancelWrite === null && (retry || steerAfterStop))
      ) {
        this.writeCancel(send)
      }
    }
  }

  private writeCancel(send: TSend): void {
    const write = this.deps.connection.cancel()
    this.cancelWrite = write
    const settled = () => {
      if (this.cancelWrite === write) {
        this.cancelWrite = null
      }
    }
    void write.then(settled, () => {
      if (this.cancelWrite !== write) {
        return
      }
      if (this.active === send && this.reason === 'stop') {
        this.cancelWrite = 'failed'
      } else {
        if (this.active === send) {
          this.active = null
        }
        this.cancelWrite = null
      }
    })
  }

  private armSteerTimeout(stillWaiting: () => boolean): void {
    const { onCancelTimeout, agentName, cancelGraceMs } = this.deps
    if (this.reason === 'steer' && onCancelTimeout && !this.timer && this.state === 'idle') {
      const delay = Math.max(0, cancelGraceMs ?? ACP_STOP_GRACE_MS)
      this.timer = setTimeout(() => {
        this.timer = null
        if (stillWaiting()) {
          this.state = 'recycling'
          onCancelTimeout(`${agentName} did not answer cancellation`)
        }
      }, delay)
    }
  }

  end(): boolean {
    const recycled = this.state === 'recycling'
    this.clear(this.active ?? undefined, true)
    if (recycled) {
      this.state = 'recycled'
    }
    return recycled
  }

  clear(send?: TSend, abortRecycle = send === undefined): void {
    if (send !== undefined && this.active === send) {
      this.active = null
      this.activeOutsidePrompt = false
      this.cancelWrite = null
    }
    if (abortRecycle && this.state === 'recycling') {
      this.state = 'idle'
    }
    this.clearSteerTimeout()
  }

  private clearSteerTimeout(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }
}

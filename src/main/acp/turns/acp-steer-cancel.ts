import { ACP_STOP_GRACE_MS } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'

/** Sends one session/cancel per active prompt and bounds how long a steer waits for it. */
export class AcpSteerCancel<TSend> {
  private state: 'idle' | 'recycling' | 'recycled' = 'idle'
  private active: TSend | null = null
  // Why the active cancel was asked for; a cancel for anything but a waiting message wins.
  private reason: AcpPromptCancel = 'steer'
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly deps: AcpStructuredTurnsDeps,
    // A message waits to run once the cancelled prompt ends.
    private readonly waiting: () => boolean
  ) {}

  is = (state: 'recycling' | 'recycled'): boolean => this.state === state
  isCancelled = (send: TSend): boolean => this.active === send || this.state === 'recycling'

  /** Why the prompt's end was asked for: only to take a waiting message ('steer'), else a stop.
   *  A Stop withdraws waiting messages, so a stopped prompt is never a steer; nor is one cancelled
   *  for any other reason (a permission-mode switch). */
  cause(send: TSend, stopped: boolean): AcpPromptCancel | undefined {
    if (!stopped && !this.isCancelled(send)) {
      return undefined
    }
    return !stopped && this.waiting() && this.reason === 'steer' ? 'steer' : 'stop'
  }

  /** A steer's cancel is bounded by the cancel deadline; any other ('stop') is not. */
  request(send: TSend, reason: AcpPromptCancel, stillWaiting: () => boolean): void {
    const { onCancelTimeout, agentName, cancelGraceMs } = this.deps
    if (reason === 'steer' && onCancelTimeout && !this.timer && this.state === 'idle') {
      const delay = Math.max(0, cancelGraceMs ?? ACP_STOP_GRACE_MS)
      this.timer = setTimeout(() => {
        this.timer = null
        if (stillWaiting()) {
          this.state = 'recycling'
          onCancelTimeout(`${agentName} did not answer cancellation`)
        }
      }, delay)
    }
    this.reason = this.active === send && this.reason === 'stop' ? 'stop' : reason
    if (this.active !== send) {
      this.active = send
      this.deps.connection.cancel().catch(() => {
        if (this.active === send) {
          this.active = null
        }
      })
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
    }
    if (abortRecycle && this.state === 'recycling') {
      this.state = 'idle'
    }
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }
}

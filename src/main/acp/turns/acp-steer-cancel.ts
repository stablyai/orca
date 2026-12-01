import { ACP_STOP_GRACE_MS } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'

/** Sends one session/cancel per active prompt and bounds how long a steer waits for it. */
export class AcpSteerCancel<TSend> {
  private state: 'idle' | 'recycling' | 'recycled' = 'idle'
  private active: TSend | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: AcpStructuredTurnsDeps) {}

  is = (state: 'recycling' | 'recycled'): boolean => this.state === state
  isCancelled = (send: TSend): boolean => this.active === send || this.state === 'recycling'

  /** Why the prompt's end was asked for: only to take a waiting message ('steer'), else a stop.
   *  A Stop withdraws waiting messages, so a stopped prompt is never a steer. */
  cause(send: TSend, stopped: boolean, waiting: boolean): AcpPromptCancel | undefined {
    if (stopped || (this.isCancelled(send) && !waiting)) {
      return 'stop'
    }
    return this.isCancelled(send) ? 'steer' : undefined
  }

  request(send: TSend, armDeadline: boolean, stillWaiting: () => boolean): void {
    const { onCancelTimeout, agentName, cancelGraceMs } = this.deps
    if (armDeadline && onCancelTimeout && !this.timer && this.state === 'idle') {
      const delay = Math.max(0, cancelGraceMs ?? ACP_STOP_GRACE_MS)
      this.timer = setTimeout(() => {
        this.timer = null
        if (stillWaiting()) {
          this.state = 'recycling'
          onCancelTimeout(`${agentName} did not answer cancellation`)
        }
      }, delay)
    }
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

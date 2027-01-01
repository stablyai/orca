import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { StreamLink } from '../attachment/stream-link'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { ClaimGatedInput } from '../input/claim-gated-input'
import { createRemoteRuntimeViewportBatcher } from '../output/remote-runtime-pty-batching'

const RESIZE_FLUSH_MS = 33
const CLAIM_CONFIRM_WINDOW_MS = 1_000

type PaneSize = { cols: number; rows: number }

/** The size this pane wants and how the host learns it: a resize follows the pane, a claim takes the terminal's size back from another viewer. */
export class PaneViewport {
  private wantedSize: PaneSize | null = null
  // The host answers a claim with a fit-override event; until then a repeat of the same grid is a no-op.
  private unconfirmedClaim:
    | (PaneSize & { stream: RemoteRuntimeMultiplexedTerminal; sentAt: number })
    | null = null
  // Why: recovery holds viewport sends, so the intent must survive to the stream that releases typing.
  private deferred: 'claim' | 'resize' | null = null
  private readonly resizeBatcher = createRemoteRuntimeViewportBatcher(
    RESIZE_FLUSH_MS,
    (cols, rows) => this.send(cols, rows, false)
  )

  constructor(
    private readonly bound: Pick<BoundTerminal, 'connected' | 'handle'>,
    private readonly streamLink: Pick<StreamLink, 'current'>,
    private readonly hostCalls: Pick<PaneHostCalls, 'call'>,
    private readonly claimGatedInput: Pick<
      ClaimGatedInput,
      'isWaiting' | 'startWaiting' | 'drainTo'
    >,
    private readonly clientId: string,
    private readonly isBlocked: () => boolean
  ) {}

  get wanted(): PaneSize | null {
    return this.wantedSize
  }

  /** The size a terminal is opened with; the subscribe tells the host. */
  startWith(size: { cols?: number; rows?: number }): void {
    this.wantedSize = { cols: size.cols ?? 80, rows: size.rows ?? 24 }
  }

  resize(cols: number, rows: number): boolean {
    return this.change(cols, rows, false)
  }

  claim(cols: number, rows: number): boolean {
    return this.change(cols, rows, true)
  }

  isClaimInFlight(): boolean {
    return (
      this.claimGatedInput.isWaiting ||
      (this.unconfirmedClaim !== null && this.isRecent(this.unconfirmedClaim.sentAt))
    )
  }

  /** Another viewer holds the size now, so the same claim is worth sending again. */
  peerTookOver(): void {
    this.unconfirmedClaim = null
  }

  /** For a new stream: sends what changed while it was opened. A host still resolving the PTY takes no viewport frames yet. */
  catchUp(
    stream: RemoteRuntimeMultiplexedTerminal,
    sizeAtSubscribe: PaneSize | null,
    takesFrames: boolean
  ): void {
    if (this.deferred) {
      if (takesFrames) {
        this.replayDeferred(stream)
      }
    } else if (this.claimGatedInput.isWaiting && this.wantedSize) {
      if (!this.isUnconfirmed(stream, this.wantedSize.cols, this.wantedSize.rows)) {
        stream.claimViewport(this.wantedSize.cols, this.wantedSize.rows)
        this.unconfirmedClaim = { stream, ...this.wantedSize, sentAt: Date.now() }
      }
    } else if (
      this.wantedSize &&
      (this.wantedSize.cols !== sizeAtSubscribe?.cols ||
        this.wantedSize.rows !== sizeAtSubscribe?.rows)
    ) {
      stream.resize(this.wantedSize.cols, this.wantedSize.rows)
    }
  }

  // Why before input: typing released at the ack must land at this viewer's grid, not a peer's.
  replayDeferred(stream: RemoteRuntimeMultiplexedTerminal): void {
    const { deferred } = this
    this.deferred = null
    if (!deferred || !this.wantedSize) {
      return
    }
    const { cols, rows } = this.wantedSize
    if (deferred === 'claim' && this.isUnconfirmed(stream, cols, rows)) {
      return
    }
    const sent =
      deferred === 'resize' ? stream.resize(cols, rows) : stream.claimViewport(cols, rows)
    if (!sent) {
      // Why: a failed write starts another recovery, whose stream must still carry this intent.
      this.defer(deferred === 'claim')
    } else if (deferred === 'claim') {
      this.unconfirmedClaim = { stream, cols, rows, sentAt: Date.now() }
    }
  }

  flushQueued(): void {
    this.resizeBatcher.flush()
  }

  clearQueued(): void {
    this.resizeBatcher.clear()
  }

  private change(cols: number, rows: number, claim: boolean): boolean {
    if (!this.bound.connected || !this.bound.handle) {
      return false
    }
    this.wantedSize = { cols, rows }
    if (this.isBlocked()) {
      this.defer(claim)
    } else if (claim) {
      this.resizeBatcher.clear()
      this.send(cols, rows, true)
    } else {
      // Why: xterm fit emits resize bursts on drag/layout-restore; remote runtimes only need the last viewport per frame.
      this.resizeBatcher.queue(cols, rows)
    }
    return true
  }

  private defer(claim: boolean): void {
    // Why: the replay sends the latest viewport; an older queued batch flushing after it would win.
    this.resizeBatcher.clear()
    this.deferred = claim ? 'claim' : (this.deferred ?? 'resize')
  }

  private send(cols: number, rows: number, claim: boolean): void {
    const targetHandle = this.bound.handle
    if (!this.bound.connected || !targetHandle) {
      return
    }
    if (this.isBlocked()) {
      this.defer(claim)
      return
    }
    const stream = this.streamLink.current(targetHandle)
    if (claim && stream && this.isUnconfirmed(stream, cols, rows)) {
      // Why: a reveal's resume and its layout observer each claim the same grid one frame apart.
      this.claimGatedInput.drainTo(stream)
      return
    }
    if (claim ? stream?.claimViewport(cols, rows) : stream?.resize(cols, rows)) {
      if (claim && stream) {
        this.unconfirmedClaim = { stream, cols, rows, sentAt: Date.now() }
        this.claimGatedInput.drainTo(stream)
      } else if (
        this.unconfirmedClaim &&
        !this.isUnconfirmed(this.unconfirmedClaim.stream, cols, rows)
      ) {
        // Why: the host now holds a different grid, so a later claim of the old one is new again.
        this.unconfirmedClaim = null
      }
      return
    }
    if (claim) {
      this.claimGatedInput.startWaiting()
    }
    void this.hostCalls
      .call('terminal.updateViewport', {
        terminal: targetHandle,
        client: { id: this.clientId, type: 'desktop' },
        viewport: { cols, rows },
        ...(claim ? { claim: true } : {})
      })
      .catch(() => {})
  }

  private isUnconfirmed(
    stream: RemoteRuntimeMultiplexedTerminal,
    cols: number,
    rows: number
  ): boolean {
    const claim = this.unconfirmedClaim
    return (
      claim !== null &&
      claim.stream === stream &&
      claim.cols === cols &&
      claim.rows === rows &&
      this.isRecent(claim.sentAt)
    )
  }

  /** Why bounded: a claim the host dropped must stay retryable by the next activity. */
  private isRecent(sentAt: number): boolean {
    return Date.now() - sentAt < CLAIM_CONFIRM_WINDOW_MS
  }
}

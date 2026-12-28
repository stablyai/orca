import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks
} from '#shared/terminal/input/terminal-input'
import { runtimeTerminalErrorMessage } from '@/runtime/hosted-terminals/streams/runtime-terminal-error-message'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { PaneOpenings } from '../attachment/pane-openings'
import type { StreamLink } from '../attachment/stream-link'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { RemoteRuntimePtyBatcher } from '../output/remote-runtime-pty-batching'
import type { PaneViewport } from '../viewport/pane-viewport'
import type { ClaimGatedInput } from './claim-gated-input'
import type { SequencedInput } from './sequenced-input'
import type { UnconfirmedSends } from './unconfirmed-sends'

/** The ways input leaves for the host: over the stream, behind a size claim, or as a call of its own. */
export class TypingDelivery {
  constructor(
    private readonly bound: Pick<BoundTerminal, 'handle' | 'connected' | 'destroyed'>,
    private readonly openings: Pick<PaneOpenings, 'epoch' | 'isCurrent' | 'callbacks'>,
    private readonly streamLink: Pick<StreamLink, 'current'>,
    private readonly hostCalls: Pick<PaneHostCalls, 'call'>,
    private readonly viewport: Pick<PaneViewport, 'wanted'>,
    private readonly claimGatedInput: Pick<ClaimGatedInput, 'isWaiting' | 'queue' | 'whenSettled'>,
    private readonly sequencedInput: Pick<
      SequencedInput,
      'hasUnacknowledged' | 'send' | 'sendAccepted'
    >,
    private readonly unconfirmedSends: UnconfirmedSends,
    private readonly clientId: string,
    private readonly isBlocked: () => boolean,
    private readonly onError: (error: unknown) => void
  ) {}

  get isOpen(): boolean {
    return this.bound.connected && Boolean(this.bound.handle) && !this.isBlocked()
  }

  /** Sent, but the host has not confirmed it or did not take it. */
  get hasUndelivered(): boolean {
    return this.sequencedInput.hasUnacknowledged || this.unconfirmedSends.hasUndeliveredFallback
  }

  /** False when it went nowhere, so the caller may still hold it. */
  write(text: string, queryReply = false, flagQueryReply = queryReply): boolean {
    const targetHandle = this.bound.handle
    const targetEpoch = this.openings.epoch
    if (!this.bound.connected || !targetHandle || this.isBlocked()) {
      return false
    }
    const stream = this.streamLink.current(targetHandle)
    if (stream?.acknowledgesInput()) {
      // Why true even if unsent: a failed write closes this stream, and the reattach replays the journal.
      this.sequencedInput.send(stream, targetHandle, [
        { text, queryReply, ...(flagQueryReply !== queryReply ? { flagQueryReply } : {}) }
      ])
      return true
    }
    if (stream?.sendInput(text, undefined, flagQueryReply)) {
      return true
    }
    if (this.claimGatedInput.isWaiting) {
      // Why: a claim during subscribe/reconnect has no stream record yet; hold its input so the stream emits claim+input in one order.
      this.claimGatedInput.queue(text, queryReply, flagQueryReply)
      return true
    }
    this.writeByCall(targetHandle, targetEpoch, text, queryReply)
    return true
  }

  /** Resolves to true once the host has the input; typing batched ahead of it goes first. */
  async writeAccepted(
    data: string,
    batch: Pick<RemoteRuntimePtyBatcher, 'drain' | 'takePending'>,
    signal: AbortSignal | undefined
  ): Promise<boolean> {
    const targetHandle = this.bound.handle
    if (!this.bound.connected || !targetHandle || this.isBlocked() || signal?.aborted) {
      return false
    }
    if (!data) {
      return true
    }
    await batch.drain()
    if (!this.canReach(targetHandle)) {
      return false
    }
    if (this.claimGatedInput.isWaiting && !this.streamLink.current(targetHandle)) {
      const ready = await this.claimGatedInput.whenSettled()
      if (!ready || !this.bound.connected || this.bound.handle !== targetHandle) {
        return false
      }
    }
    // Why: normal sendInput may be awaiting size validation; drain it before acknowledged writes so terminal bytes stay ordered.
    const pendingTyping = batch.takePending()
    const text = `${pendingTyping}${data}`
    try {
      const tooLarge = isTerminalInputTooLargeWithDeferredMeasurement(text)
      if (typeof tooLarge === 'boolean' ? tooLarge : await tooLarge) {
        return false
      }
    } catch {
      return false
    }
    if (signal?.aborted) {
      return false
    }
    const stream = this.streamLink.current(targetHandle)
    if (stream?.acknowledgesInput()) {
      return this.sequencedInput.sendAccepted(stream, targetHandle, pendingTyping, data, signal)
    }
    try {
      for (const chunk of iterateTerminalInputChunks(text)) {
        if (!this.canReach(targetHandle) || signal?.aborted) {
          return false
        }
        // Why: acknowledged sends order behind pending debounce text but must not collapse large paste back into one remote RPC.
        const result = await this.unconfirmedSends.trackTyping(
          targetHandle,
          this.call(targetHandle, chunk)
        )
        if (result.send.accepted !== true) {
          return false
        }
      }
      return true
    } catch (error) {
      // Why: stale-handle errors must retire the mirror (recoverable via next snapshot), not dead-end in a red xterm banner (#7718).
      if (this.bound.handle === targetHandle) {
        this.onError(error)
      }
      return false
    }
  }

  /** The host's stream says that it did not take the input. */
  noteRefused(): void {
    // Without input acks the frame answers refused input, which the journal never held.
    if (
      this.bound.handle &&
      this.streamLink.current(this.bound.handle)?.acknowledgesInput() !== true
    ) {
      this.unconfirmedSends.noteFallbackAnswer(false)
    }
    this.reportUnavailable()
  }

  reportUnavailable(): void {
    if (!this.bound.destroyed) {
      this.openings.callbacks.onWriteUnavailable?.()
    }
  }

  private writeByCall(
    targetHandle: string,
    targetEpoch: number,
    text: string,
    queryReply: boolean
  ): void {
    this.unconfirmedSends.beginFallback()
    const request = this.call(targetHandle, text)
    void (
      queryReply
        ? this.unconfirmedSends.track(targetHandle, request)
        : this.unconfirmedSends.trackTyping(targetHandle, request)
    )
      .then((result) => {
        this.unconfirmedSends.noteFallbackAnswer(result.send.accepted === true)
        if (
          this.bound.connected &&
          this.openings.isCurrent(targetEpoch) &&
          this.bound.handle === targetHandle &&
          result.send.accepted !== true
        ) {
          this.reportUnavailable()
        }
      })
      .catch((error) => {
        if (!this.openings.isCurrent(targetEpoch) || this.bound.handle !== targetHandle) {
          return
        }
        if (runtimeTerminalErrorMessage(error).includes('terminal_not_writable')) {
          this.unconfirmedSends.noteFallbackAnswer(false)
          this.reportUnavailable()
        } else {
          this.onError(error)
        }
      })
      .finally(() => {
        this.unconfirmedSends.endFallback()
      })
  }

  private call(handle: string, text: string): Promise<{ send: RuntimeTerminalSend }> {
    const { wanted } = this.viewport
    return this.hostCalls.call<{ send: RuntimeTerminalSend }>('terminal.send', {
      terminal: handle,
      text,
      client: { id: this.clientId, type: 'desktop' },
      ...(wanted ? { viewport: wanted, claimViewport: true as const } : {})
    })
  }

  private canReach(handle: string): boolean {
    return this.bound.connected && this.bound.handle === handle && !this.isBlocked()
  }
}

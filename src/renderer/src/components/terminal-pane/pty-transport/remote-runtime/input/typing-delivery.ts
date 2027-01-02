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

type TypingDeliveryDeps = {
  bound: Pick<BoundTerminal, 'handle' | 'connected' | 'destroyed'>
  openings: Pick<PaneOpenings, 'epoch' | 'isCurrent' | 'callbacks'>
  streamLink: Pick<StreamLink, 'current'>
  hostCalls: Pick<PaneHostCalls, 'call'>
  viewport: Pick<PaneViewport, 'wanted'>
  claimGatedInput: Pick<ClaimGatedInput, 'isWaiting' | 'queue' | 'whenSettled'>
  sequencedInput: Pick<SequencedInput, 'hasUnacknowledged' | 'send' | 'sendAccepted'>
  unconfirmedSends: UnconfirmedSends
  clientId: string
  isBlocked: () => boolean
  onError: (error: unknown) => void
}

/** The ways input leaves for the host: over the stream, behind a size claim, or as a call of its own. */
export class TypingDelivery {
  constructor(private readonly deps: TypingDeliveryDeps) {}

  get isOpen(): boolean {
    return this.deps.bound.connected && Boolean(this.deps.bound.handle) && !this.deps.isBlocked()
  }

  /** Sent, but the host has not confirmed it or did not take it. */
  get hasUndelivered(): boolean {
    return (
      this.deps.sequencedInput.hasUnacknowledged ||
      this.deps.unconfirmedSends.hasUndeliveredFallback
    )
  }

  /** False when it went nowhere, so the caller may still hold it. */
  write(text: string, queryReply = false, flagQueryReply = queryReply): boolean {
    const targetHandle = this.deps.bound.handle
    const targetEpoch = this.deps.openings.epoch
    if (!this.deps.bound.connected || !targetHandle || this.deps.isBlocked()) {
      return false
    }
    const stream = this.deps.streamLink.current(targetHandle)
    if (stream?.acknowledgesInput()) {
      // Why true even if unsent: a failed write closes this stream, and the reattach replays the journal.
      this.deps.sequencedInput.send(stream, targetHandle, [
        { text, queryReply, ...(flagQueryReply !== queryReply ? { flagQueryReply } : {}) }
      ])
      return true
    }
    if (stream?.sendInput(text, undefined, flagQueryReply)) {
      return true
    }
    if (this.deps.claimGatedInput.isWaiting) {
      // Why: a claim during subscribe/reconnect has no stream record yet; hold its input so the stream emits claim+input in one order.
      this.deps.claimGatedInput.queue(text, queryReply, flagQueryReply)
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
    const targetHandle = this.deps.bound.handle
    if (!this.deps.bound.connected || !targetHandle || this.deps.isBlocked() || signal?.aborted) {
      return false
    }
    if (!data) {
      return true
    }
    await batch.drain()
    if (!this.canReach(targetHandle)) {
      return false
    }
    if (this.deps.claimGatedInput.isWaiting && !this.deps.streamLink.current(targetHandle)) {
      const ready = await this.deps.claimGatedInput.whenSettled()
      if (!ready || !this.deps.bound.connected || this.deps.bound.handle !== targetHandle) {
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
    const stream = this.deps.streamLink.current(targetHandle)
    if (stream?.acknowledgesInput()) {
      return this.deps.sequencedInput.sendAccepted(
        stream,
        targetHandle,
        pendingTyping,
        data,
        signal
      )
    }
    try {
      for (const chunk of iterateTerminalInputChunks(text)) {
        if (!this.canReach(targetHandle) || signal?.aborted) {
          return false
        }
        // Why: acknowledged sends order behind pending debounce text but must not collapse large paste back into one remote RPC.
        const result = await this.deps.unconfirmedSends.trackTyping(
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
      if (this.deps.bound.handle === targetHandle) {
        this.deps.onError(error)
      }
      return false
    }
  }

  /** The host's stream says that it did not take the input. */
  noteRefused(): void {
    // Without input acks the frame answers refused input, which the journal never held.
    if (
      this.deps.bound.handle &&
      this.deps.streamLink.current(this.deps.bound.handle)?.acknowledgesInput() !== true
    ) {
      this.deps.unconfirmedSends.noteFallbackAnswer(false)
    }
    this.reportUnavailable()
  }

  reportUnavailable(): void {
    if (!this.deps.bound.destroyed) {
      this.deps.openings.callbacks.onWriteUnavailable?.()
    }
  }

  private writeByCall(
    targetHandle: string,
    targetEpoch: number,
    text: string,
    queryReply: boolean
  ): void {
    this.deps.unconfirmedSends.beginFallback()
    const request = this.call(targetHandle, text)
    void (
      queryReply
        ? this.deps.unconfirmedSends.track(targetHandle, request)
        : this.deps.unconfirmedSends.trackTyping(targetHandle, request)
    )
      .then((result) => {
        this.deps.unconfirmedSends.noteFallbackAnswer(result.send.accepted === true)
        if (
          this.deps.bound.connected &&
          this.deps.openings.isCurrent(targetEpoch) &&
          this.deps.bound.handle === targetHandle &&
          result.send.accepted !== true
        ) {
          this.reportUnavailable()
        }
      })
      .catch((error) => {
        if (!this.deps.openings.isCurrent(targetEpoch) || this.deps.bound.handle !== targetHandle) {
          return
        }
        if (runtimeTerminalErrorMessage(error).includes('terminal_not_writable')) {
          this.deps.unconfirmedSends.noteFallbackAnswer(false)
          this.reportUnavailable()
        } else {
          this.deps.onError(error)
        }
      })
      .finally(() => {
        this.deps.unconfirmedSends.endFallback()
      })
  }

  private call(handle: string, text: string): Promise<{ send: RuntimeTerminalSend }> {
    const { wanted } = this.deps.viewport
    return this.deps.hostCalls.call('terminal.send', {
      terminal: handle,
      text,
      client: { id: this.deps.clientId, type: 'desktop' },
      ...(wanted ? { viewport: wanted, claimViewport: true as const } : {})
    })
  }

  private canReach(handle: string): boolean {
    return this.deps.bound.connected && this.deps.bound.handle === handle && !this.deps.isBlocked()
  }
}

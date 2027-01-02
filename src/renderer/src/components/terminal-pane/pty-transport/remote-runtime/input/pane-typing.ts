import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { getRemoteRuntimeTerminalHandle } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { AcceptedInputOptions } from '../../input/pty-preconnect-input-buffer'
import type { IpcPtyTransportOptions } from '../../pty-transport-types'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { PaneOpenings } from '../attachment/pane-openings'
import type { StreamLink } from '../attachment/stream-link'
import { createRemoteRuntimePtyTextBatcher } from '../output/remote-runtime-pty-batching'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'
import type { ClaimGatedInput } from './claim-gated-input'
import { createRemoteRuntimeDisconnectedInputGrace } from './remote-runtime-disconnected-input-grace'
import {
  createRemoteRuntimeRecoveryInputHold,
  type RemoteRuntimeInputEndpoint,
  type RestoredInputExpectation
} from './remote-runtime-recovery-input-hold'
import type { SequencedInput } from './sequenced-input'
import type { TypingDelivery } from './typing-delivery'

const BATCH_FLUSH_MS = 8

type HeldInputRelease = {
  stream: RemoteRuntimeMultiplexedTerminal
  waitingForValidation: boolean
}

type PaneTypingOptions = Pick<
  IpcPtyTransportOptions,
  | 'bufferInputUntilConnect'
  | 'releasePreconnectInput'
  | 'keepTypeAheadForNewTerminal'
  | 'keepTypeAheadThroughWake'
  | 'onTypingDiscardedBeforeBind'
>

type PaneTypingDeps = {
  environmentId: string
  opts: PaneTypingOptions
  bound: Pick<
    BoundTerminal,
    'handle' | 'connected' | 'connecting' | 'ended' | 'destroyed' | 'endpoint'
  >
  openings: Pick<PaneOpenings, 'epoch' | 'isCurrent'>
  streamLink: Pick<StreamLink, 'current' | 'isReady' | 'acceptsInput'>
  recovery: Pick<RemoteRuntimePtyRecoveryState, 'currentPhase' | 'isActive'>
  claimGatedInput: Pick<ClaimGatedInput, 'moveTypingTo'>
  sequencedInput: Pick<
    SequencedInput,
    'sendTyping' | 'resume' | 'discard' | 'discardAtReplacement' | 'reportLostToReplacement'
  >
  delivery: Pick<TypingDelivery, 'isOpen' | 'hasUndelivered' | 'write' | 'writeAccepted'>
  isBlocked: () => boolean
  isServerTooOld: () => boolean
}

/** Where the pane's typing enters. It goes out at once, waits out an outage, or is dropped, and the older input always goes first. */
export class PaneTyping {
  private readonly hold = createRemoteRuntimeRecoveryInputHold({
    holdBeforeFirstConnect: true,
    // A closed pane has nobody left to tell.
    onTypingDiscardedBeforeBind: () => {
      if (!this.deps.bound.destroyed) {
        this.deps.opts.onTypingDiscardedBeforeBind?.()
      }
    },
    onTypingDiscardedAtReplacement: () => this.deps.sequencedInput.reportLostToReplacement()
  })
  private readonly batch = createRemoteRuntimePtyTextBatcher(
    BATCH_FLUSH_MS,
    (text) => {
      if (!this.writeBatched(text)) {
        this.holdUnsentText(text)
      }
    },
    {
      // Why: without the ack journal an accepted write's separate RPC could overtake an immediate key.
      sendLeadingEdge: () =>
        // A hold replaying through sendNow must not re-enter its own queue.
        !this.hold.isHolding() &&
        this.deps.bound.handle !== null &&
        this.deps.streamLink.current(this.deps.bound.handle)?.acknowledgesInput() === true
    }
  )
  private readonly outageGrace = createRemoteRuntimeDisconnectedInputGrace()
  private releasing: HeldInputRelease | null = null
  private isFirstConnect = true
  // The attach or wake connect whose pre-bind typing settles the moment it binds, before held keys release.
  private bindExpectation: { expectation: RestoredInputExpectation; wake: boolean } | null = null

  constructor(private readonly deps: PaneTypingDeps) {}

  send(data: string, inputKind: TerminalInputKind): boolean {
    if (!this.releaseThenShouldHold(inputKind)) {
      return this.sendNow(data)
    }
    if (!data) {
      return true
    }
    // Why: earlier input still in size validation reaches the hold later; queue behind it.
    if (this.batch.hasPendingValidation()) {
      return this.batch.push(data)
    }
    this.batch.flush()
    return this.hold.enqueue(this.holdEndpoint(), data, inputKind)
  }

  sendReply(data: string, flagQueryReply: boolean): boolean {
    const targetHandle = this.deps.bound.handle
    const targetEpoch = this.deps.openings.epoch
    if (!this.deps.delivery.isOpen) {
      return false
    }
    if (!data) {
      return true
    }
    // Why: wait behind async validation, but keep the reply as its own host-classifiable write.
    if (this.batch.hasPendingValidation()) {
      this.batch.enqueueAfterValidation(() => {
        if (
          !this.deps.openings.isCurrent(targetEpoch) ||
          this.deps.bound.handle !== targetHandle ||
          !this.deps.delivery.isOpen
        ) {
          return
        }
        const pending = this.batch.takePending()
        if (pending) {
          this.writeBatched(pending)
        }
        this.deps.delivery.write(data, true, flagQueryReply)
      })
      return true
    }
    const pending = this.batch.takePending()
    if (pending && !this.writeBatched(pending)) {
      return false
    }
    return this.deps.delivery.write(data, true, flagQueryReply)
  }

  sendAccepted(
    data: string,
    inputKind: TerminalInputKind,
    options: AcceptedInputOptions | undefined
  ): Promise<boolean> {
    if (!this.releaseThenShouldHold(inputKind) || !data) {
      return this.sendAcceptedNow(data, options)
    }
    if (this.batch.hasPendingValidation()) {
      return this.holdAcceptedAfterValidation(data, inputKind, options)
    }
    this.batch.flush()
    return this.hold.enqueueAccepted(this.holdEndpoint(), data, inputKind, options)
  }

  // Hold typing for the known terminal during binding/recovery and through bounded disconnected grace (#25784).
  isHolding(): boolean {
    return this.waitsForTerminal() && !this.deps.isServerTooOld()
  }

  private waitsForTerminal(): boolean {
    if (this.deps.bound.destroyed || this.deps.bound.ended) {
      return false
    }
    if (this.deps.bound.handle === null) {
      return this.hold.isHoldingBeforeBind()
    }
    if (this.deps.recovery.currentPhase === 'disconnected') {
      return !this.discardExpired()
    }
    return (
      this.releasing?.waitingForValidation === true ||
      (this.deps.recovery.isActive && !this.deps.streamLink.acceptsInput()) ||
      (this.deps.bound.connecting && !this.deps.bound.connected) ||
      this.hold.isHolding()
    )
  }

  hasUndelivered(): boolean {
    // Why: input past the outage grace is never sent, and nothing discards it until the next key or retry.
    return (
      !this.outageGrace.isExpired() &&
      (this.batch.hasPendingInput() ||
        this.hold.hasPendingInput() ||
        this.deps.delivery.hasUndelivered)
    )
  }

  /** Sends what waited, once the terminal takes input; safe to call at any time. */
  release(): void {
    const boundHandle = this.deps.bound.handle
    if (this.deps.bound.destroyed || this.deps.bound.ended || !boundHandle) {
      this.discard()
      return
    }
    const stream = this.deps.streamLink.current(boundHandle)
    if (!this.takesInputNow() || !stream) {
      return
    }
    if (this.releasing?.stream === stream) {
      return
    }
    if (!this.hold.isHolding()) {
      this.deps.sequencedInput.resume(stream, boundHandle)
      return
    }
    this.releasing = { stream, waitingForValidation: this.batch.hasPendingValidation() }
    if (this.releasing.waitingForValidation) {
      void this.releaseAfterValidation(this.releasing, boundHandle)
    } else {
      this.releaseValidated(stream, boundHandle)
    }
  }

  /** Recovery begins: input that never reached a stream waits for the next one. */
  holdUnsent(): void {
    this.deps.claimGatedInput.moveTypingTo((text) => this.holdUnsentText(text))
    this.batch.flush()
  }

  /** Drops held and unconfirmed input, not the batch: a pane that leaves still sends that, see `flushLast`. */
  discard(replaced?: 'replaced'): void {
    this.releasing = null
    this.hold.discard(replaced)
    if (replaced) {
      this.deps.sequencedInput.discardAtReplacement()
    } else {
      this.deps.sequencedInput.discard()
    }
  }

  discardBatch(): void {
    this.batch.clear()
  }

  /** The user's wake gave the pane a successor for a slept terminal: keys held for it go there. */
  followWake(from: string, to: RemoteRuntimeInputEndpoint): void {
    this.hold.retarget(from, to)
  }

  /** Like `followWake`, for a pane that was bound: what it already sent is not sent again. */
  followRebind(from: string, to: RemoteRuntimeInputEndpoint): void {
    this.releasing = null
    this.deps.sequencedInput.discard()
    this.hold.retarget(from, to)
  }

  // Why: the pane's own gate, re-read now; startup work (an agent resume) must not run behind typed keys.
  keepsThroughWake(): boolean {
    return (
      this.deps.opts.bufferInputUntilConnect === true &&
      this.deps.opts.releasePreconnectInput?.() !== false
    )
  }

  // Why: typing on a restored screen reaches its original terminal only, never a fresh create.
  expectForConnect(sessionId: string | undefined): RestoredInputExpectation {
    // Why: a brand-new pane shows no old screen, so its typing belongs to the terminal it creates.
    const newTerminal =
      !sessionId &&
      this.isFirstConnect &&
      this.deps.opts.keepTypeAheadForNewTerminal?.('connect') === true
    // Why: a slept pane the server names no terminal for still wakes into its own; typing goes to that terminal.
    const wake =
      !sessionId && this.deps.opts.keepTypeAheadThroughWake?.() === true && this.keepsThroughWake()
    this.isFirstConnect = false
    const expectation =
      newTerminal || wake
        ? this.hold.expectNewTerminal()
        : this.hold.expect(this.restoredEndpoint(sessionId))
    this.bindExpectation = wake ? { expectation, wake: true } : null
    return expectation
  }

  /** `createdFresh`: an adopted or cold-restored terminal is not the one typed into. */
  settleConnect(expectation: RestoredInputExpectation, createdFresh: boolean): void {
    const boundHandle =
      this.deps.bound.handle !== null && !this.deps.bound.destroyed ? this.deps.bound.handle : null
    this.hold.settleExpectation(
      expectation,
      boundHandle !== null,
      // Startup work, or replayed history, that appeared since mount must not run behind typing.
      boundHandle &&
        createdFresh &&
        this.deps.opts.releasePreconnectInput?.() !== false &&
        this.deps.opts.keepTypeAheadForNewTerminal?.('bind') === true
        ? this.deps.bound.endpoint(boundHandle)
        : null
    )
    if (this.deps.bound.handle && this.hold.isHolding()) {
      this.release()
    }
  }

  // Why: like the local attach, keys typed before it reach the terminal this pane names, never another.
  expectForAttach(ptyId: string): void {
    const expectation = this.hold.expect(
      this.deps.opts.bufferInputUntilConnect && this.deps.opts.releasePreconnectInput?.() !== false
        ? this.restoredEndpoint(ptyId)
        : null
    )
    // Settled at bind: unsettled, a mismatched release re-arms the hold and swallows all later typing.
    this.bindExpectation = { expectation, wake: false }
  }

  settleAtBind(boundHandle: string, keysFollowWake = false): void {
    const pending = this.bindExpectation
    this.bindExpectation = null
    if (!pending) {
      return
    }
    const endpoint = pending.expectation.endpoint
    if (endpoint && endpoint.handle !== boundHandle && !keysFollowWake) {
      // Why: keys typed at the old screen never reach its replacement (#10065); dropping them here shows the notice.
      this.discardBatch()
      this.discard()
    }
    this.hold.settleExpectation(
      pending.expectation,
      true,
      pending.wake ? { handle: boundHandle, incarnationId: null } : undefined
    )
  }

  /** The pane is leaving: nothing settles at a bind any more, and held keys are dropped. */
  leave(): void {
    this.bindExpectation = null
    this.discard()
  }

  /** The last batched keys still go to the terminal the pane is leaving. */
  flushLast(): void {
    this.batch.flush()
    this.batch.clear()
    // Why: the flush journals its keys, and no ack can reach a pane that has left.
    this.deps.sequencedInput.discard()
  }

  noteDisconnected(): void {
    this.outageGrace.start()
  }

  /** A retry within the grace keeps the held keys; one after it starts fresh. */
  noteRetryAfterDisconnect(): void {
    if (this.discardExpired()) {
      // Why: a retry after the grace starts fresh; keys typed during it belong to this attempt.
      this.outageGrace.reset()
    } else {
      this.outageGrace.carryThroughRetry()
    }
  }

  noteRecoveryIdle(): void {
    // Why before the reset: input that outlived the grace must not release into the recovered pane.
    this.discardExpired()
    this.outageGrace.reset()
  }

  noteRecoveryDisposed(): void {
    this.outageGrace.reset()
    this.discard()
  }

  private sendNow(data: string): boolean {
    if (!this.deps.delivery.isOpen) {
      return false
    }
    if (!data) {
      return true
    }
    // Why: literal LF bytes from paste/programmatic input must survive; callers use \r or the enter flag for semantic Enter.
    return this.batch.push(data)
  }

  private sendAcceptedNow(
    data: string,
    options: AcceptedInputOptions | undefined
  ): Promise<boolean> {
    return this.deps.delivery.writeAccepted(data, this.batch, options?.signal)
  }

  private writeBatched(text: string): boolean {
    const { handle } = this.deps.bound
    // Why: input held before these keys goes first.
    const mustWait =
      this.releasing?.waitingForValidation ||
      (this.hold.isHolding() && handle && !this.deps.streamLink.current(handle))
    return mustWait && this.deps.delivery.isOpen
      ? this.hold.enqueue(this.holdEndpoint(), text, 'driving')
      : this.deps.delivery.write(text)
  }

  // Why: these bytes never reached a stream, so holding them for the reattach cannot duplicate them.
  private holdUnsentText(text: string): void {
    if (this.isHolding()) {
      this.hold.enqueue(this.holdEndpoint(), text, 'driving')
    }
  }

  // Why: reserves this key's slot behind input still in size validation, which reaches the hold first.
  private holdAcceptedAfterValidation(
    data: string,
    inputKind: TerminalInputKind,
    options: AcceptedInputOptions | undefined
  ): Promise<boolean> {
    const targetHandle = this.deps.bound.handle
    return new Promise<boolean>((resolve) => {
      let ran = false
      this.batch.enqueueAfterValidation(() => {
        ran = true
        if (options?.sameTerminalOnly && this.deps.bound.handle !== targetHandle) {
          resolve(false)
          return
        }
        this.batch.flush()
        resolve(
          this.isHolding()
            ? this.hold.enqueueAccepted(this.holdEndpoint(), data, inputKind, options)
            : this.sendAcceptedNow(data, options)
        )
      })
      // Why: a cleared batcher skips the reserved slot; settle instead of hanging the caller.
      void this.batch.drain().then(() => {
        if (!ran) {
          resolve(false)
        }
      })
    })
  }

  // Why: releases a stale hold first, so the hold check reads the handle that release left bound.
  private releaseThenShouldHold(inputKind: TerminalInputKind): boolean {
    if (this.hold.isHolding() && !this.hold.isHoldingBeforeBind()) {
      this.release()
    }
    return inputKind !== 'query-reply' && this.isHolding()
  }

  private async releaseAfterValidation(
    release: HeldInputRelease,
    boundHandle: string
  ): Promise<void> {
    const targetEpoch = this.deps.openings.epoch
    do {
      await this.batch.drain()
    } while (this.releasing === release && this.batch.hasPendingValidation())
    if (this.releasing !== release) {
      return
    }
    release.waitingForValidation = false
    if (
      this.deps.openings.isCurrent(targetEpoch) &&
      this.deps.bound.handle === boundHandle &&
      this.deps.streamLink.current(boundHandle) === release.stream
    ) {
      this.releaseValidated(release.stream, boundHandle)
    } else {
      this.releasing = null
    }
  }

  private releaseValidated(stream: RemoteRuntimeMultiplexedTerminal, boundHandle: string): void {
    const release = this.releasing
    if (
      this.deps.bound.destroyed ||
      this.deps.bound.ended ||
      this.deps.bound.handle !== boundHandle ||
      !this.takesInputNow()
    ) {
      this.releasing = null
      return
    }
    // Why: the debounce suffix belongs after the held prefix, never ahead of its replay.
    const pending = this.batch.takePending()
    if (pending) {
      this.hold.enqueue(this.holdEndpoint(), pending, 'driving')
    }
    // Why first: journaled bytes were typed before anything in the hold.
    this.deps.sequencedInput.resume(stream, boundHandle)
    const active = this.hold.release(this.deps.bound.endpoint(boundHandle), {
      isCurrent: () =>
        this.deps.bound.connected &&
        this.deps.bound.handle === boundHandle &&
        !this.deps.isBlocked(),
      // Why: the 1 Mi-code-unit hold fits the 16 MiB ceiling; one journal batch survives a mid-send outage.
      sendInput: (data) => {
        const current = this.deps.streamLink.current(boundHandle)
        if (!current?.acknowledgesInput()) {
          return this.sendNow(data)
        }
        this.deps.sequencedInput.sendTyping(current, boundHandle, data)
        return true
      },
      sendInputImmediate: (data) => this.sendReply(data, true),
      sendInputAccepted: (data, _inputKind, options) => this.sendAcceptedNow(data, options),
      continuesAfterFailedWrite: () =>
        this.deps.streamLink.current(boundHandle)?.acknowledgesInput() === true
    })
    const settle = (): void => {
      if (this.releasing === release) {
        this.releasing = null
      }
    }
    if (active) {
      void active.done.then(settle, settle)
    } else {
      settle()
    }
  }

  takesInputNow(): boolean {
    return (
      this.deps.bound.connected &&
      !this.deps.isBlocked() &&
      (this.deps.streamLink.isReady || this.deps.streamLink.acceptsInput())
    )
  }

  private discardExpired(): boolean {
    if (!this.outageGrace.isExpired()) {
      return false
    }
    this.discard()
    return true
  }

  // Unbound restored-screen typing stays scoped to its expected terminal until connect settles, never a replacement (#10065).
  private holdEndpoint(): RemoteRuntimeInputEndpoint | null {
    return this.deps.bound.handle && !this.hold.isHoldingBeforeBind()
      ? this.deps.bound.endpoint(this.deps.bound.handle)
      : null
  }

  // Why: only a connect naming this transport's own remote id restores a terminal typing may reach.
  private restoredEndpoint(ptyId: string | undefined): RemoteRuntimeInputEndpoint | null {
    const restoredHandle = ptyId ? getRemoteRuntimeTerminalHandle(ptyId) : null
    return restoredHandle && toRemoteRuntimePtyId(restoredHandle, this.deps.environmentId) === ptyId
      ? { handle: restoredHandle, incarnationId: null }
      : null
  }
}

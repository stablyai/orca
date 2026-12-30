import { TerminalEventStreamIds } from '../frames/terminal-event-stream-ids'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import {
  encodeTerminalStreamFrame,
  type TerminalStreamOpcode
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  recordE2eRemoteStreamFrame,
  recordE2eRemoteTransportSubscribe,
  unsubscribeRuntimeEnvironmentForE2e
} from '../diagnostics/remote-runtime-terminal-e2e-control'
import { disposeRemoteTerminalStreamState } from '../remote-terminal-stream-disposal'
import type { RemoteRuntimeMultiplexedTerminalState } from '../remote-terminal-stream-state'
import type { RuntimeEnvironmentSubscriptionHandle } from '../../../rpc/subscriptions/runtime-environment-subscription-handle'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision
} from '../../../rpc/environment-revisions/runtime-environment-revision'
import {
  refreshRuntimeEnvironmentsAfterPairingChange,
  runtimeEnvironmentPairingChangedError
} from '../../../rpc/environment-revisions/runtime-environment-pairing-refresh'
import { serverTooOldError } from '@/runtime/rpc/compatibility/too-old-servers'
import { translate } from '@/i18n/i18n'

const remoteConnectionClosed = (): string =>
  translate('auto.runtime.remoteTerminal.connectionClosed', 'Remote runtime connection closed.')

export abstract class RemoteRuntimeTerminalMultiplexerBase {
  readonly pairingId: string
  private readonly registration
  private readonly environmentRevision
  protected readonly eventStreamIds = new TerminalEventStreamIds()
  protected readonly streams = new Map<number, RemoteRuntimeMultiplexedTerminalState>()
  protected subscription: RuntimeEnvironmentSubscriptionHandle | null = null
  protected connectPromise: Promise<void> | null = null
  protected readyResolver: (() => void) | null = null
  protected readyRejecter: ((error: Error) => void) | null = null
  protected ready = false
  protected nextStreamId = 1
  protected nextSnapshotRequestId = 1

  constructor(
    readonly environmentId: string,
    private readonly releaseIfCurrent: (
      environmentId: string,
      multiplexer: RemoteRuntimeTerminalMultiplexerBase
    ) => void,
    /** Set when this carries one terminal only (see the registry). */
    protected readonly soleTerminal = false,
    protected readonly onSharedStreamCut?: (environmentId: string) => void
  ) {
    this.pairingId = pairingEnvironmentId(environmentId)
    this.registration = getRuntimeEnvironmentRegistration(this.pairingId)
    this.environmentRevision = getRuntimeEnvironmentRevision(this.pairingId)
  }

  protected abstract handleResponse(response: RuntimeRpcResponse<unknown>): void
  protected abstract handleBinary(bytes: Uint8Array<ArrayBufferLike>): void

  matchesCurrentEnvironmentRevision(): boolean {
    // Registration identity already changes on every revision, including same-id retirement.
    return this.registration
      ? getRuntimeEnvironmentRegistration(this.pairingId) === this.registration
      : getRuntimeEnvironmentRevision(this.pairingId) === this.environmentRevision
  }

  closeForEnvironmentReplacement(): void {
    this.handleClose('Runtime environment pairing changed.')
  }

  /** Recoverable: the panes stay and attach again once the updated server answers. */
  closeForRefusedServer(): void {
    // Why first: a pane still attaching parks on this error, but gives up on the translated close message.
    const refusal = serverTooOldError(this.environmentId)
    if (refusal) {
      this.readyRejecter?.(refusal)
    }
    this.handleClose()
  }

  closeForEnvironmentRetirement(): void {
    this.handleClose('Runtime environment was removed or replaced by another machine.', false)
  }

  protected allocateStreamId(): number {
    const start = this.nextStreamId
    do {
      const candidate = this.nextStreamId
      this.nextStreamId = this.nextStreamId >= 0x7fffffff ? 1 : this.nextStreamId + 1
      if (!this.streams.has(candidate)) {
        return candidate
      }
    } while (this.nextStreamId !== start)
    throw new Error('No remote terminal stream ids available.')
  }

  protected allocateSnapshotRequestId(): number {
    const id = this.nextSnapshotRequestId
    this.nextSnapshotRequestId =
      this.nextSnapshotRequestId >= 0x7fffffff ? 1 : this.nextSnapshotRequestId + 1
    return id
  }

  /** Opens the shared stream while the caller's create RPC is in flight, so the two round trips
   *  overlap. The returned release closes it again if the caller never subscribed. */
  prewarm(): () => void {
    void this.ensureConnected().catch(() => {})
    return () => this.closeIfIdle()
  }

  protected ensureConnected(): Promise<void> {
    if (
      !this.matchesCurrentEnvironmentRevision() ||
      (this.pairingId !== this.environmentId && this.environmentRevision === undefined)
    ) {
      return Promise.reject(runtimeEnvironmentPairingChangedError())
    }
    const refusal = serverTooOldError(this.environmentId)
    if (refusal) {
      return Promise.reject(refusal)
    }
    if (this.ready && this.subscription) {
      return Promise.resolve()
    }
    if (this.connectPromise) {
      return this.connectPromise
    }
    const connectPromise = new Promise<void>((resolve, reject) => {
      this.readyResolver = resolve
      this.readyRejecter = reject
      const previewTerminal = window.api.runtimeEnvironments.previewOnly
        ? this.streams.values().next().value?.terminal
        : undefined
      recordE2eRemoteTransportSubscribe()
      void window.api.runtimeEnvironments
        .subscribe(
          {
            selector: this.environmentId,
            method: 'terminal.multiplex',
            params: previewTerminal ? { previewTerminal } : {},
            timeoutMs: 15_000,
            expectedEnvironmentPairingRevision: this.environmentRevision
          },
          {
            onResponse: (response) => this.handleResponse(response),
            onBinary: (bytes) => this.handleBinary(bytes),
            onError: (error) =>
              this.handleConnectionError(
                Object.assign(new Error(error.message), { code: error.code })
              ),
            onClose: () => this.handleClose('Remote Orca runtime closed the connection.')
          }
        )
        .then((subscription) => {
          if (this.connectPromise !== connectPromise || (!this.ready && !this.readyRejecter)) {
            // Preload listens before IPC returns, so close/error can release the multiplexer before subscribe resolves; discard late handles.
            unsubscribeRuntimeEnvironmentForE2e(subscription)
            return
          }
          this.subscription = subscription
          this.resolveReadyIfConnected()
        })
        .catch(async (error) => {
          if (this.connectPromise === connectPromise) {
            this.connectPromise = null
            this.readyResolver = null
            this.readyRejecter = null
          }
          // Why: a pane retries on this rejection; it must find the re-read pairing, not the stale one.
          await refreshRuntimeEnvironmentsAfterPairingChange(error)
          reject(error instanceof Error ? error : new Error(String(error)))
        })
    })
    this.connectPromise = connectPromise
    return this.connectPromise
  }

  protected sendFrame(
    streamId: number,
    opcode: TerminalStreamOpcode,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array(),
    seq = 0,
    flags = 0
  ): boolean {
    if (!this.matchesCurrentEnvironmentRevision() || !this.ready || !this.subscription) {
      return false
    }
    try {
      this.subscription.sendBinary(
        encodeTerminalStreamFrame({ opcode, streamId, seq, ...(flags ? { flags } : {}), payload })
      )
      recordE2eRemoteStreamFrame(opcode)
      return true
    } catch (error) {
      this.handleClose(
        error instanceof Error ? error.message : 'Remote terminal transport write failed.'
      )
      return false
    }
  }

  protected resolveReadyIfConnected(): void {
    if (!this.ready || !this.subscription) {
      return
    }
    this.readyResolver?.()
    this.readyResolver = null
    this.readyRejecter = null
  }

  protected handleConnectionError(error: Error): void {
    if (!isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))) {
      this.failConnection(error)
      return
    }
    // Why first: a waiting subscriber needs the code, which the close below reduces to its message.
    this.readyRejecter?.(error)
    this.handleClose(error.message)
  }

  protected failConnection(error: Error): void {
    this.readyRejecter?.(error)
    this.readyResolver = null
    this.readyRejecter = null
    for (const stream of this.streams.values()) {
      // Why: a stream still awaiting ensureConnected receives this failure through its rejected promise.
      if (stream.subscriptionRequested) {
        stream.callbacks.onError?.(error.message)
      }
    }
    this.handleClose(undefined, false, error.message)
  }

  protected handleClose(message?: string, recoverable = true, refusal?: string): void {
    const streams = Array.from(this.streams.values())
    const closingSubscription = this.subscription
    this.ready = false
    this.connectPromise = null
    this.readyRejecter?.(new Error(message ?? remoteConnectionClosed()))
    this.readyResolver = null
    this.readyRejecter = null
    this.subscription = null
    if (closingSubscription) {
      unsubscribeRuntimeEnvironmentForE2e(closingSubscription)
    }
    this.eventStreamIds.clear()
    this.streams.clear()
    // Why: close callbacks may resubscribe synchronously; release first so every replacement shares the new environment multiplexer.
    this.releaseIfCurrent(this.environmentId, this)
    for (const stream of streams) {
      disposeRemoteTerminalStreamState(stream, message ?? remoteConnectionClosed())
      const canHandleClose = Boolean(stream.callbacks.onTransportClose)
      stream.callbacks.onTransportClose?.({
        recoverable,
        ...(refusal && !stream.subscriptionRequested ? { refusal } : {})
      })
      if (message && !canHandleClose) {
        stream.callbacks.onError?.(message)
      }
    }
  }

  protected addStream(stream: RemoteRuntimeMultiplexedTerminalState): void {
    this.streams.set(stream.streamId, stream)
    this.eventStreamIds.track(stream)
  }

  protected removeStream(stream: RemoteRuntimeMultiplexedTerminalState): void {
    this.eventStreamIds.forget(stream)
    this.streams.delete(stream.streamId)
  }

  protected closeIfIdle(): void {
    if (this.streams.size > 0) {
      return
    }
    if (this.subscription) {
      unsubscribeRuntimeEnvironmentForE2e(this.subscription)
    }
    this.subscription = null
    this.connectPromise = null
    this.ready = false
    this.releaseIfCurrent(this.environmentId, this)
  }
}

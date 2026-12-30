import {
  subscribeDedicatedWebRuntime,
  enrollWebRuntimeSubscription
} from './web-runtime-dedicated-subscription'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import { RuntimeHostStatusOwner } from '../../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import type {
  RuntimeHostStatusSnapshot,
  RuntimeHostStatusResponse
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from './web-runtime-request-registry'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WebRuntimeConnectionTransport } from './web-runtime-connection-transport'
import type { WebRuntimeCredentialSource } from '../security/web-runtime-credential-source'
import { subscribeWebRuntimeFileWatch } from './web-runtime-file-watch-subscription'
import type { WebRuntimeConnectionState } from './web-runtime-connection-frame-router'
import {
  pinWebRuntimeSubscription,
  sharedRequestSubscriptionOptions,
  type WebRuntimeSubscribeOptions,
  type WebRuntimeSubscriptionCallbacks,
  type WebRuntimeTransportSubscription,
  type WebRuntimeTransportSubscriptionHandle
} from './web-runtime-subscription-contract'
import { pairedRuntimeConnectionToken } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'

export class WebRuntimeClient {
  private readonly transport: WebRuntimeConnectionTransport
  private readonly fileWatchTeardownRetries = new Map<string, Set<() => Promise<void>>>()
  private readonly childClients = new Set<WebRuntimeClient>()

  readonly statusOwner?: RuntimeHostStatusOwner

  private readonly credential: WebRuntimeCredentialSource | undefined

  constructor(
    private readonly connection: PairedRuntimeConnection,
    options: {
      reconnect?: boolean
      // Absent: the connection's token over legacy framing, as before device keys.
      credential?: WebRuntimeCredentialSource
      allowKeyMigration?: boolean
      assertCurrent?: () => void
      status?: {
        environmentId: string
        pairingRevision: number
        publish: (snapshot: RuntimeHostStatusSnapshot) => void
        verified: (response: RuntimeHostStatusResponse) => void
      }
    } = {}
  ) {
    this.credential = options.credential
    this.transport = new WebRuntimeConnectionTransport(
      connection,
      {
        now: () => this.now(),
        isDocumentVisible: () => this.isDocumentVisible()
      },
      {
        reconnect: options.reconnect,
        credential: options.credential,
        allowKeyMigration: options.allowKeyMigration,
        assertCurrent: options.assertCurrent,
        onStateChanged: (state) => {
          if (state === 'auth-failed') {
            this.statusOwner?.authenticationRejected()
          }
          this.statusOwner?.connectionChanged(
            state === 'connected'
              ? 'ready'
              : state === 'disconnected' || state === 'auth-failed'
                ? 'disconnected'
                : 'connecting'
          )
        }
      }
    )
    if (options.status) {
      const status = options.status
      this.statusOwner = new RuntimeHostStatusOwner({
        ...status,
        persistent: true,
        request: (signal) =>
          this.transport.call('status.get', undefined, {
            timeoutMs: 15_000,
            signal
          }) as Promise<RuntimeHostStatusResponse>,
        verified: (response) => {
          status.verified(response)
          return true
        }
      })
      this.statusOwner.connectionChanged(
        this.transport.state === 'connected' ? 'ready' : 'connecting'
      )
      this.statusOwner.activate()
    }
  }

  get connectionEpoch(): number {
    return this.transport.requestRegistry.connectionEpoch
  }

  call(
    method: string,
    params?: unknown,
    options?: Parameters<WebRuntimeConnectionTransport['call']>[2] & { force?: true }
  ): Promise<RuntimeRpcResponse<unknown>> {
    // The status owner holds the server's own status, never that of a host it relays to.
    return method === 'status.get' && this.statusOwner && !options?.route?.executionHost
      ? this.statusOwner.refresh(options)
      : this.transport.call(method, params, options)
  }

  subscribe(
    method: string,
    params: unknown,
    callbacks: WebRuntimeSubscriptionCallbacks,
    options?: WebRuntimeSubscribeOptions
  ): Promise<WebRuntimeTransportSubscriptionHandle> {
    try {
      throwIfSignalAborted(options?.signal)
      const sharedRequest = sharedRequestSubscriptionOptions(method, options)
      return method === 'files.watch'
        ? subscribeWebRuntimeFileWatch({
            params,
            callbacks,
            subscribe: (wrapped) =>
              this.subscribeOnCurrentConnection('files.watch', params, wrapped, options),
            call: (callMethod, callParams, callOptions) =>
              this.call(callMethod, callParams, { ...callOptions, route: options?.route }),
            teardownRetries: this.fileWatchTeardownRetries
          })
        : sharedRequest
          ? this.subscribeOnCurrentConnection(method, params, callbacks, sharedRequest)
          : this.subscribeDedicated(method, params, callbacks, options)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  private subscribeDedicated(
    method: string,
    params: unknown,
    callbacks: WebRuntimeSubscriptionCallbacks,
    options?: WebRuntimeSubscribeOptions
  ): Promise<WebRuntimeTransportSubscriptionHandle> {
    return subscribeDedicatedWebRuntime({
      createClient: () =>
        new WebRuntimeClient(this.connection, {
          credential: this.credential
        }),
      children: this.childClients,
      subscribe: (client, wrapped) =>
        client.subscribeOnCurrentConnection(method, params, wrapped, options),
      callbacks,
      options
    })
  }

  close(options: { notifySubscriptions?: boolean } = {}): void {
    this.statusOwner?.dispose()
    const shouldNotifySubscriptions = options.notifySubscriptions ?? true
    for (const child of Array.from(this.childClients)) {
      child.close({ notifySubscriptions: shouldNotifySubscriptions })
    }
    this.childClients.clear()
    this.fileWatchTeardownRetries.clear()
    this.transport.close(options)
  }

  private async subscribeOnCurrentConnection(
    method: string,
    params: unknown,
    callbacks: WebRuntimeSubscriptionCallbacks,
    options?: WebRuntimeSubscribeOptions
  ): Promise<WebRuntimeTransportSubscriptionHandle> {
    const expectedConnectionEpoch =
      options?.expectedEnvironmentRuntimeId === undefined
        ? undefined
        : await pinWebRuntimeSubscription(this, options, this.waitForConnected(options.timeoutMs))
    return enrollWebRuntimeSubscription({
      method,
      params,
      callbacks,
      options: {
        ...options,
        assertCurrent: () => {
          options?.assertCurrent?.()
          if (
            expectedConnectionEpoch !== undefined &&
            expectedConnectionEpoch !== this.connectionEpoch
          ) {
            throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
          }
          options?.beforeSend?.()
        }
      },
      waitForConnected: (timeout, signal) => this.waitForConnected(timeout, signal),
      nextId: () => this.nextId(),
      subscriptions: this.subscriptions,
      sendEncrypted: (message) => this.sendEncrypted(message),
      sendBinary: (bytes) => this.sendEncryptedBinary(bytes),
      deviceToken: pairedRuntimeConnectionToken(this.connection)
    })
  }

  protected now(): number {
    return Date.now()
  }

  protected isDocumentVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  protected get state(): WebRuntimeConnectionState {
    return this.transport.state
  }

  private get subscriptions(): Map<string, WebRuntimeTransportSubscription> {
    return this.transport.subscriptions
  }

  private waitForConnected(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
    return this.transport.waitForConnected(timeoutMs, signal)
  }

  private sendEncrypted(message: unknown): boolean {
    return this.transport.sendEncrypted(message)
  }

  private sendEncryptedBinary(bytes: Uint8Array<ArrayBufferLike>): boolean {
    return this.transport.sendEncryptedBinary(bytes)
  }

  private nextId(): string {
    return this.transport.nextId()
  }
}

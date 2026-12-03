// One multiplexed ACP stdio process serving many concurrent chat leases over a single JSON-RPC peer.
import type { z } from 'zod'
import {
  afterProviderOutputDrains,
  PROVIDER_EXIT_OUTPUT_DRAIN_MS
} from '../../provider-process/provider-exit-output-drain'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import type {
  AuthenticateResponse,
  ClientCapabilities,
  Implementation,
  InitializeRequest,
  InitializeResponse
} from '../generated/acp-protocol.generated'
import {
  ACP_PROTOCOL_VERSION,
  AuthenticateResponseSchema,
  InitializeResponseSchema
} from '../generated/acp-protocol.generated'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import { callAcpSession, type AcpSessionCallOptions } from '../protocol/acp-session-call'
import { AcpConnectionClosedError, AcpRpcError } from '../transport/acp-errors'
import { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import { resolveAcpPeerOptions } from '../transport/acp-peer-limits'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  awaitSharedServerSpawn,
  redactSharedServerStderr,
  sharedServerExitError,
  startSharedServerProcess
} from './acp-shared-server-process'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type {
  AcpSharedServerHost,
  AcpSharedServerProcess,
  SpawnAcpSharedServerProcess
} from './acp-shared-server-types'

export class AcpSharedServer implements AcpSharedServerHost, ProviderAcquisitionConnection {
  readonly leases = new Set<AcpSharedServerLease>()
  private readonly router = new AcpSharedServerSessionRouter()
  private readonly exitListeners = new Set<() => void>()
  private readonly managed: AcpSharedServerProcess
  private readonly peer: AcpJsonRpcPeer
  private readonly authPromises = new Map<string, Promise<AuthenticateResponse>>()
  private initialized?: Promise<InitializeResponse>
  private closing = false
  private error?: Error
  private processError?: Error
  private lost?: Error
  private finishExit?: () => void
  private outputEndTimer?: ReturnType<typeof setTimeout>
  private stdoutPaused = false
  readonly spawned: Promise<void>

  constructor(
    readonly spec: AcpSharedServerSpec,
    private readonly config: {
      clientInfo?: Implementation
      clientCapabilities?: ClientCapabilities
      onFreed: (server: AcpSharedServer) => void
      onDiagnostic?: (message: string) => void
      spawnProcess?: SpawnAcpSharedServerProcess
      cleanupTemp?: () => Promise<void>
    }
  ) {
    this.managed = startSharedServerProcess(spec.launch, config.spawnProcess)
    const { child } = this.managed
    this.peer = new AcpJsonRpcPeer(
      child.stdout,
      child.stdin,
      {
        onRequest: (method, params, context) => this.router.routeRequest(method, params, context),
        onNotification: (method, params) => this.router.routeNotification(method, params),
        onDiagnostic: config.onDiagnostic,
        onOutputEnd: (_err, finish) => {
          this.outputEndTimer = setTimeout(finish, PROVIDER_EXIT_OUTPUT_DRAIN_MS)
          this.outputEndTimer.unref()
        },
        onClose: (err) => this.onPeerClosed(err)
      },
      resolveAcpPeerOptions({ closeOnInputEnd: false })
    )
    this.spawned = awaitSharedServerSpawn(child)
    child.on('error', (err) => {
      this.processError ??= err
      this.peer.close(err)
    })
    child.stderr.on('error', (err) => this.peer.close(err))
    this.managed.onExit((exit) => this.onProcessExit(exit))
  }

  get pid(): number | undefined {
    return this.managed.child.pid
  }
  get closed(): boolean {
    return this.closing || this.peer.closed || this.exited
  }
  get exited(): boolean {
    return this.managed.rootVerdict === 'exited'
  }
  get spawnAbsence(): ProviderSpawnAbsence | null {
    return this.managed.spawnAbsence
  }
  get exitStatus(): ProviderProcessExit | null {
    return this.managed.exitStatus
  }
  get lastCloseResult(): Readonly<ManagedProviderProcess['lastCloseResult']> {
    return this.managed.lastCloseResult
  }
  get lostBeforeExit(): Error | undefined {
    return this.lost
  }

  stderrTail = (): string => redactSharedServerStderr(this.managed)

  attachLease(options: AcpAgentConnectionOptions): AcpSharedServerLease {
    const lease = new AcpSharedServerLease(this, options)
    this.leases.add(lease)
    return lease
  }

  releaseLease(lease: AcpSharedServerLease): void {
    this.leases.delete(lease)
    this.syncReadingPaused()
    this.config.onFreed(this)
  }

  initialize(): Promise<InitializeResponse> {
    this.initialized ??= callAcpSession(
      this.peer,
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          ...this.config.clientCapabilities
        },
        ...(this.config.clientInfo === undefined ? {} : { clientInfo: this.config.clientInfo })
      } satisfies InitializeRequest,
      InitializeResponseSchema,
      undefined
    )
      .then((response) => {
        if (response.protocolVersion !== ACP_PROTOCOL_VERSION) {
          const err = new AcpRpcError(
            -32602,
            `Unsupported ACP protocol version: ${response.protocolVersion}`
          )
          this.peer.close(err)
          throw err
        }
        return response
      })
      .catch((err) => {
        this.initialized = undefined
        throw err
      })
    return this.initialized
  }

  authenticate(methodId: string): Promise<AuthenticateResponse> {
    const existing = this.authPromises.get(methodId)
    if (existing) {
      return existing
    }
    const promise = callAcpSession(
      this.peer,
      'authenticate',
      { methodId },
      AuthenticateResponseSchema,
      undefined
    ).catch((err) => {
      this.authPromises.delete(methodId)
      throw err
    })
    this.authPromises.set(methodId, promise)
    return promise
  }

  invoke<T>(
    _lease: AcpSharedServerLease,
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    answered: ((signedIn: boolean) => void) | undefined,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> {
    return callAcpSession(this.peer, method, params, schema, answered, received, timeoutMs, options)
  }

  requestRaw = (
    method: string,
    params: unknown,
    timeoutMs: number | null = null
  ): Promise<unknown> =>
    this.peer.request(method, params, {
      timeoutMs,
      ...(timeoutMs === null ? {} : { onTimeout: 'cancel' as const })
    })

  notify = (method: string, params: unknown): Promise<void> => this.peer.notify(method, params)
  beginSessionCreate = (): void => this.router.beginSessionCreate()
  endSessionCreate = (): void => this.router.endSessionCreate()
  registerSession = (sessionId: string, lease: AcpSharedServerLease): void =>
    this.router.register(sessionId, lease)
  unregisterSession = (sessionId: string, lease: AcpSharedServerLease): void =>
    this.router.unregister(sessionId, lease)

  syncReadingPaused(): void {
    const anyPaused = [...this.leases].some((lease) => lease.readingPaused)
    if (anyPaused && !this.stdoutPaused) {
      this.stdoutPaused = true
      this.managed.child.stdout.pause()
    } else if (!anyPaused && this.stdoutPaused) {
      this.stdoutPaused = false
      this.managed.child.stdout.resume()
    }
  }

  onExit(listener: () => void): void {
    if (this.exited) {
      listener()
      return
    }
    this.exitListeners.add(listener)
  }

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    this.closing ||= this.managed.rootVerdict !== 'exited'
    clearTimeout(this.outputEndTimer)
    this.finishExit?.()
    this.peer.drainNotifications(error)
    return this.managed
      .close()
      .then((result) => result.root === 'exited' || result.killDelivered === true)
      .finally(() => this.peer.close(error))
  }

  private onPeerClosed(err: Error): void {
    if (
      !this.error &&
      !this.closing &&
      this.managed.rootVerdict !== 'exited' &&
      err !== this.processError
    ) {
      this.lost = err
    }
    this.error ??= err
    if (this.closing || this.managed.rootVerdict === 'exited') {
      return
    }
    void this.managed.close().catch(() => undefined)
    for (const lease of this.leases) {
      lease.handleServerLost(err)
    }
  }

  private onProcessExit(exit: ProviderProcessExit): void {
    const expected = this.closing
    const finish = (): void => {
      clearTimeout(this.outputEndTimer)
      const err = sharedServerExitError({
        managed: this.managed,
        command: this.spec.launch.command,
        existingError: this.error,
        expected,
        exit
      })
      this.peer.close(err)
      this.router.clear()
      const active = Array.from(this.leases)
      this.leases.clear()
      active.forEach((lease) => lease.handleServerExited(err, exit, expected))
      const listeners = Array.from(this.exitListeners)
      this.exitListeners.clear()
      listeners.forEach((listener) => {
        try {
          listener()
        } catch {
          /* Exit listeners cannot break cleanup. */
        }
      })
      void this.config.cleanupTemp?.().catch(() => undefined)
      this.config.onFreed(this)
    }
    if (this.closing || exit.processless || this.peer.closed) {
      finish()
    } else {
      this.finishExit = afterProviderOutputDrains(
        this.managed.child.stdout,
        finish,
        this.managed.child
      )
    }
  }
}

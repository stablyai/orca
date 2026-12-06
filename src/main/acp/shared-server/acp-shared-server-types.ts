import type { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { z } from 'zod'
import type { AgentSessionRunPlacementLaunch } from '../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type {
  AuthenticateResponse,
  ClientCapabilities,
  Implementation,
  InitializeResponse
} from '../generated/acp-protocol.generated'
import type { AcpLaunchGate } from '../launch/acp-launch-gate'
import type { AcpSharedServerArgsResolver } from '../launch/acp-launch-contract'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerLease } from './acp-shared-server-lease'

export type AcpSharedServerHost = {
  readonly pid: number | undefined
  readonly spawned: Promise<void>
  readonly closed: boolean
  readonly loginInvalidated: boolean
  readonly exited: boolean
  readonly hasActiveLeases: boolean
  readonly spawnAbsence: ProviderSpawnAbsence | null
  readonly exitStatus: ProviderProcessExit | null
  readonly lastCloseResult: Readonly<ManagedProviderProcess['lastCloseResult']>
  readonly lostBeforeExit: Error | undefined
  stderrTail(): string
  initialize(): Promise<InitializeResponse>
  authenticate(methodId: string): Promise<AuthenticateResponse>
  invoke<T>(
    lease: AcpSharedServerLease,
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    answered: ((signedIn: boolean) => void) | undefined,
    received?: (response: T) => void,
    timeoutMs?: number | null,
    options?: AcpSessionCallOptions
  ): Promise<T>
  requestRaw(
    method: string,
    params: unknown,
    timeoutMs?: number | null,
    onId?: (id: number) => void
  ): Promise<unknown>
  notify(method: string, params: unknown): Promise<void>
  abandonRequests(
    entries: Iterable<{ id: number; onLateReply?: (result: unknown, hasResult: boolean) => void }>,
    error: Error
  ): void
  beginSessionCreate(): void
  endSessionCreate(): void
  registerSession(
    sessionId: string,
    lease: AcpSharedServerLease
  ): { method: string; params: unknown }[]
  unregisterSession(sessionId: string, lease: AcpSharedServerLease): void
  reserveClosingSession(sessionId: string, lease: AcpSharedServerLease): boolean
  releaseClosingSession(sessionId: string, lease: AcpSharedServerLease): void
  retireIfSolo(lease: AcpSharedServerLease): void
  retireForOrphan(): void
  drain(loginInvalidated?: boolean): void
  retireForUnprovenClose(): Promise<boolean>
  waitForStop(): Promise<boolean>
  onLeaseDetached(lease: AcpSharedServerLease): void
  releaseLease(lease: AcpSharedServerLease): void
}

/** Injectable process seam for unit tests; production spawns via spawnManagedProviderProcess. */
export type AcpSharedServerProcess = Pick<
  ManagedProviderProcess,
  | 'rootVerdict'
  | 'spawnAbsence'
  | 'lastCloseResult'
  | 'exitStatus'
  | 'stderrTail'
  | 'onExit'
  | 'close'
> & {
  readonly child: EventEmitter & {
    readonly pid?: number | undefined
    readonly stdout: Readable
    readonly stdin: Writable
    readonly stderr: Readable
  }
}

export type SpawnAcpSharedServerProcess = (launch: ProviderProcessLaunch) => AcpSharedServerProcess

export type AcpUnprovenRelayOwner = {
  onExit: (listener: () => void) => void
  close: () => Promise<boolean>
}

export type AcpSharedServerRetireMode = 'guard' | 'drain'

export type AcpSharedServerConfig = {
  clientInfo?: Implementation
  clientCapabilities?: ClientCapabilities
  onFreed: (server: AcpSharedServer) => void
  onRetired?: (server: AcpSharedServer, mode: AcpSharedServerRetireMode) => void
  onStopping?: (server: AcpSharedServer, done: Promise<boolean>) => void
  onDiagnostic?: (message: string) => void
  spawnProcess?: SpawnAcpSharedServerProcess
  managed?: AcpSharedServerProcess
  relayPlacement?: Extract<AgentSessionRunPlacementLaunch, { kind: 'relayed' }>
  cleanupTemp?: () => Promise<void>
  handshakeTimeoutMs?: number
  sessionCloseTimeoutMs?: number
}

export type AcpSharedServerOpenInput = {
  launch: ProviderProcessLaunch
  sessionId?: string
  credentialStoreKey?: string
  prefixArgs?: readonly string[]
  stripArgs?: readonly string[]
  resolveArgs?: AcpSharedServerArgsResolver
  isolatedCwd?: boolean
  options: AcpAgentConnectionOptions
  version?: string
  accountKey?: string
  refreshAccountKey?: () => Promise<string | undefined>
  /** Refreshes accountKey, process launch env/args, and credentialStoreKey atomically on pool retirement retries. */
  refreshLaunch?: () => Promise<{
    accountKey: string | undefined
    launch: ProviderProcessLaunch
    credentialStoreKey?: string
    isolatedProfile?: boolean
  }>
  /** True when the server runs in an isolated per-account profile rather than the shared host ~/.gemini home. */
  isolatedProfile?: boolean
  authSignature?: string
  loginRevision?: number | (() => number | undefined)
  sharedToolProvider?: string
  privateTempDirectory?: boolean
  agent: string
  dataDirectory: string
  launchGate?: AcpLaunchGate
  clientInfo?: Implementation
  clientCapabilities?: ClientCapabilities
  signal?: AbortSignal
  closedBeforeSpawn?: () => void
  resolveCwd?: (input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }) => Promise<string> | string
  logger?: StructuredAgentSessionLogger
  onServerSpawned?: (server: AcpSharedServer) => void
}

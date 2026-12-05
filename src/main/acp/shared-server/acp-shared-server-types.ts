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
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerKeep } from './acp-shared-server-keep'
import type { KeptAcpSharedServerState } from './acp-shared-server-keep-state'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import type { AcpSharedServerRelayBinding } from './acp-shared-server-relay'

export type AcpSharedServerHost = {
  readonly pid: number | undefined
  readonly spawned: Promise<void>
  readonly closed: boolean
  readonly exited: boolean
  readonly hasActiveLeases: boolean
  readonly spawnAbsence: ProviderSpawnAbsence | null
  readonly exitStatus: ProviderProcessExit | null
  readonly lastCloseResult: Readonly<ManagedProviderProcess['lastCloseResult']>
  readonly lostBeforeExit: Error | undefined
  readonly keep?: AcpSharedServerKeep
  readonly spec?: { readonly accountKey?: string }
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
  drain(): void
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
  relay?: AcpSharedServerRelayBinding
  savedState?: KeptAcpSharedServerState
  logger?: StructuredAgentSessionLogger
  cleanupTemp?: () => Promise<void>
  handshakeTimeoutMs?: number
  sessionCloseTimeoutMs?: number
}

export type AcpSharedServerOpenInput = {
  launch: ProviderProcessLaunch
  sessionId?: string
  keepable?: boolean
  keptOnly?: boolean
  credentialStoreKey?: string
  prefixArgs?: readonly string[]
  stripArgs?: readonly string[]
  options: AcpAgentConnectionOptions
  version?: string
  accountKey?: string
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

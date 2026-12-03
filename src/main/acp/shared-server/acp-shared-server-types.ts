import type { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { z } from 'zod'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import type { ProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { AuthenticateResponse, InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSharedServerLease } from './acp-shared-server-lease'

export type AcpSharedServerHost = {
  readonly pid: number | undefined
  readonly spawned: Promise<void>
  readonly closed: boolean
  readonly exited: boolean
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

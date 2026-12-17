import { endProviderRelayPooledRunPart } from '../../../provider-relay/provider-relay-placed-records'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { PooledRelayKeep } from '../../../provider-relay/provider-relay-pooled-keep'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import type { CodexSharedLeaseRelay } from './codex-shared-lease-host'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServerRouter } from './codex-shared-server-router'
import type { CodexSharedRelayAcks } from './codex-shared-server-relay'
import {
  CODEX_SHARED_METADATA_READS,
  readCodexSharedOpenWork
} from './codex-shared-server-open-work'
import { CodexSharedServerRequests } from './codex-shared-server-requests'
import { CodexThreadSpawnSourceCache } from './codex-thread-spawn-source-cache'
import { REBUILT_BY_RESUME } from './codex-shared-server-start'
import {
  CODEX_PAYLOAD_CLASSIFIED_METHODS,
  PROVIDER_FRAME_CLASSIFICATIONS
} from '../../../native-chat/agent-session-wire/providers/provider-frame-disposition'

/** A shared server no chat here uses stops this soon after its work ends, whatever the chats' own
 *  idle-stop setting: nothing is left to resume on it but what a reopen finds in Codex. */
const HANDED_BACK_IDLE_STOP_MS = 60_000

/** Lines a reopening chat rebuilds from Codex, or status no chat shows again: unread, they never
 *  keep a handed-back server up. Anything else (plan updates, goals, errors) may be. */
const FORGETTABLE_ON_HAND_BACK = [
  ...new Set([
    ...REBUILT_BY_RESUME,
    ...Object.entries(PROVIDER_FRAME_CLASSIFICATIONS.codex).flatMap(([method, kind]) =>
      (kind === 'status-chrome' || kind === 'suppressed-benign') &&
      !CODEX_PAYLOAD_CLASSIFIED_METHODS.has(method)
        ? [method]
        : []
    )
  ])
]

/** What the keep side reads of its server. */
export type CodexKeptServer = {
  readonly leases: Set<CodexSharedServerLease>
  readonly router: CodexSharedServerRouter
  readonly physicalConnection: CodexAppServerConnection | null
  /** `attach` is set for a server reattached from the last run, from before it connects. */
  readonly relayed?: { chatKey: string; attach?: unknown } | undefined
  readonly exited: boolean
  /** Re-judges the server once a chat left. */
  ended: () => void
  stop: () => Promise<boolean>
}

export class CodexSharedServerKeep
  extends PooledRelayKeep<CodexSharedServerLease>
  implements CodexSharedLeaseRelay, CodexSharedRelayAcks
{
  /** The server process's start time, for its chats' run exit proof; undefined when unread. */
  serverStartTimeMs: number | undefined
  /** Requests Codex waits on (a thread's wait for its chat). */
  readonly requests = new CodexSharedServerRequests()
  /** Loaded threads' spawn sources, read once for every chat's reopen on this server. */
  readonly spawnSources = new CodexThreadSpawnSourceCache()
  /** Every metadata read on this server (hand-offs, close's turn reads) shares these permits. */
  private readonly readPermits = new PrioritySemaphore(CODEX_SHARED_METADATA_READS)
  protected readonly handBack = {
    idleStopMs: HANDED_BACK_IDLE_STOP_MS,
    forgettable: FORGETTABLE_ON_HAND_BACK
  }

  constructor(private readonly server: CodexKeptServer) {
    super()
  }

  get missingMcpApps(): boolean {
    return this.server.physicalConnection?.relay?.missingMcpApps === true
  }

  get relayId(): string | undefined {
    return this.server.physicalConnection?.relay?.relayId
  }

  /** Null until the server exits; true when that exit was no observation of it (its relay lost,
   *  or it handed to its daemon). */
  private exitUnproven: boolean | null = null

  /** Read once, at the server's first exit: `exitedWith` drops any later one (a lost relay's). */
  exited(error: Error): void {
    this.exitUnproven =
      providerOutcomeLost(error) ||
      this.toDaemon ||
      this.server.physicalConnection?.relay?.handedOff?.() === true
  }

  /** The server exited without that exit being observed: nothing it ran is proven over. */
  get exitUnobserved(): boolean {
    return this.exitUnproven === true
  }

  /** The chat's close proved its part (lease `workload`) ended: saved too, so a restart with
   *  sharing off opens it on its own server. An unobserved exit of the server proves no part's end. */
  recordPartial?: (
    sessionId: string,
    workload: string,
    roots: readonly string[],
    authorized: boolean
  ) => void
  recordEnd?: (sessionId: string, workload: string) => boolean | 'stale'

  partEnded(sessionId: string, workload: string): void {
    if (this.exitUnproven === true) {
      return
    }
    const recorded = this.recordEnd?.(sessionId, workload)
    if (recorded === 'stale') {
      return
    }
    this.endedChats.add(sessionId)
    if (!recorded) {
      void endProviderRelayPooledRunPart(sessionId, workload)
    }
  }

  limited(
    connection: CodexAppServerConnection,
    { priority = 0, live = () => true }: { priority?: number; live?: () => boolean } = {}
  ): Pick<CodexAppServerConnection, 'request'> {
    return {
      request: async (method, params, options) => {
        const timeoutMs = typeof options?.timeoutMs === 'number' ? options.timeoutMs : null
        const askedAt = Date.now()
        const release = await this.readPermits
          .acquire(priority, timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs))
          .catch(() => {
            throw new CodexAppServerTimeoutError(
              `codex app-server ${method} waited past its timeout`
            )
          })
        try {
          if (!live()) {
            throw new Error(`codex app-server connection is closed (${method})`)
          }
          const remaining = timeoutMs === null ? null : timeoutMs - (Date.now() - askedAt)
          if (remaining !== null && remaining <= 0) {
            throw new CodexAppServerTimeoutError(
              `codex app-server ${method} waited past its timeout`
            )
          }
          const left = remaining === null ? {} : { timeoutMs: remaining }
          return await connection.request(method, params, { ...options, ...left })
        } finally {
          release()
        }
      }
    }
  }

  metadataReads = (live: () => boolean): Pick<CodexAppServerConnection, 'request'> | undefined => {
    const connection = this.server.physicalConnection
    return connection ? this.limited(connection, { live }) : undefined
  }

  /** Nothing is held back from the ack: Codex has every chat's content. */
  floor = (): number | null => null

  leftQuietly(lease: CodexSharedServerLease): void {
    this.server.router.leave(lease)
    this.server.leases.delete(lease)
    this.server.ended()
  }

  protected leases = () => this.server.leases
  protected isExited = () => this.server.exited
  protected chatKey = () => this.server.relayed?.chatKey ?? ''
  protected keepsUnopenedWork = () =>
    this.server.relayed?.attach !== undefined ||
    this.server.physicalConnection?.relay?.reattached === true
  protected stop = () => this.server.stop()
  protected unregister = (lease: CodexSharedServerLease) => lease.unregister()
  protected readOpenWork(): Promise<Record<string, string[][]> | null> {
    const connection = this.server.physicalConnection
    if (!connection || connection.closed) {
      return Promise.resolve(null)
    }
    return readCodexSharedOpenWork(this.limited(connection))
  }
}

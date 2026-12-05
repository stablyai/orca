import { endProviderRelayPooledRunPart } from '../../../provider-relay/provider-relay-placed-records'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import {
  detachProviderRelayForQuit,
  detachProviderRelayToDaemon,
  providerRelayQuitting,
  trackProviderRelayQuitWork
} from '../../../provider-relay/app-provider-relays'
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

/**
 * A relayed shared server's side that outlives this app. Codex holds every chat's history, so the
 * app keeps no copy of the server's output: it acks each line as it reads it, and a chat that
 * reopens rebuilds from Codex (thread/resume). Quit hands each keepable chat's part to the daemon,
 * ending nothing; the server goes on once no chat on it is still open here, with the open work
 * Codex reports, and acks held from the first status read until the detach, so the daemon counts
 * every start and end that read can't see.
 */
export class CodexSharedServerKeep implements CodexSharedLeaseRelay, CodexSharedRelayAcks {
  private handedOff = false
  /** From a hand-off's first status read: no ack, so the daemon replays every later line's work. */
  private fenced = false
  private wakeAck: (() => void) | null = null
  /** Handed to its daemon while the app runs: held requests wait there, never answered here. */
  toDaemon = false
  /** The server process's start time, for its chats' run exit proof; undefined when unread. */
  serverStartTimeMs: number | undefined
  /** Requests Codex waits on (a thread's wait for its chat). */
  readonly requests = new CodexSharedServerRequests()
  /** Chats whose close here proved their part ended (until one opens here again): their run is
   *  over though the server runs on for others. */
  readonly endedChats = new Map<string, string>()

  /** Null until the server exits; true when that exit was no observation of it (its relay lost,
   *  or it handed to its daemon). */
  private exitUnproven: boolean | null = null

  /** Read at its first exit only: a later one (a lost relay's) is dropped. */
  exited(error: Error): void {
    if (this.exitUnproven !== null) {
      return
    }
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
  partEnded(sessionId: string, workload: string): void {
    if (this.exitUnproven === true) {
      return
    }
    this.endedChats.set(sessionId, workload)
    void endProviderRelayPooledRunPart(sessionId, workload)
  }

  /** Loaded threads' spawn sources, read once for every chat's reopen on this server. */
  readonly spawnSources = new CodexThreadSpawnSourceCache()

  /** Every metadata read on this server (hand-offs, close's turn reads) shares these permits. */
  private readonly readPermits = new PrioritySemaphore(CODEX_SHARED_METADATA_READS)

  constructor(private readonly server: CodexKeptServer) {}

  /**
   * The server's connection with its reads limited to four at once, across every caller. A read's
   * timeout runs from when it is asked, its wait for a permit included; one whose caller left
   * (`live` false) by then is never sent. Lower `priority` goes first (a close's own reads).
   */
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

  /** A chat's thread-state reads on this server; `live` is whether the chat still waits on them. */
  metadataReads = (live: () => boolean): Pick<CodexAppServerConnection, 'request'> | undefined => {
    const connection = this.server.physicalConnection
    return connection ? this.limited(connection, { live }) : undefined
  }

  /** Nothing is held back from the ack: Codex has every chat's content. */
  floor = (): number | null => null

  /** False while a hand-off is fenced, which holds the ack where it was. */
  durable = async (): Promise<boolean> => !this.fenced

  wake = (ack: () => void): void => {
    this.wakeAck = ack
  }

  async detachForQuit(lease: CodexSharedServerLease): Promise<void> {
    if (lease.handedOff || !this.server.leases.has(lease)) {
      return
    }
    // Nothing more is dispatched to it; its run goes on under the daemon. Acks hold from here, so
    // the daemon replays every frame this lease now drops.
    this.fenced = true
    lease.handedOff = true
    lease.unregister()
    this.settleQuit()
  }

  leftQuietly(lease: CodexSharedServerLease): void {
    this.server.router.leave(lease)
    this.server.leases.delete(lease)
    this.server.ended()
  }

  /** Quit: once no chat here is still open on it, the server goes to the daemon or stops. */
  settleQuit(): void {
    const { server } = this
    if (!providerRelayQuitting() || this.handedOff || server.exited) {
      return
    }
    const leases = [...server.leases]
    if (leases.some((lease) => !lease.handedOff)) {
      return
    }
    this.handedOff = true
    // A reattached server may run kept work of chats not open here: it goes on too, even while
    // its reattach is still connecting (no connection or lease yet).
    if (
      leases.length > 0 ||
      server.relayed?.attach !== undefined ||
      server.physicalConnection?.relay?.reattached === true
    ) {
      const chatKey = server.relayed?.chatKey ?? ''
      trackProviderRelayQuitWork(
        this.fencedOpenWork().then((open) => detachProviderRelayForQuit(chatKey, open))
      )
    } else {
      trackProviderRelayQuitWork(server.stop())
    }
  }

  /**
   * No chat here is open on it, and Codex reports work still open (or can't say): it goes back to
   * its daemon with that work (read by `fencedOpenWork`), which idle-stops it once the work ends.
   * Requests wait there, never answered here. False when it couldn't be handed back.
   */
  async handToDaemon(open: Record<string, string[][]> | null): Promise<boolean> {
    this.toDaemon = true
    const handed = await detachProviderRelayToDaemon(
      this.server.relayed?.chatKey ?? '',
      () => open,
      { idleStopMs: HANDED_BACK_IDLE_STOP_MS, forgettable: FORGETTABLE_ON_HAND_BACK }
    )
    this.toDaemon = handed
    if (!handed) {
      this.unfence()
    }
    return handed
  }

  /** The server stays with this app after all (stopped, or a chat opened on it): acks go on. */
  unfence(): void {
    // A quit's hand-off owns the fence from its first lease to the end; a quit is never undone.
    if (this.fenced && !providerRelayQuitting()) {
      this.fenced = false
      this.wakeAck?.()
    }
  }

  /** The open work Codex reports, for a detach, with the ack held from before the first read;
   *  null when it can't say. */
  async fencedOpenWork(): Promise<Record<string, string[][]> | null> {
    this.fenced = true
    const connection = this.server.physicalConnection
    if (!connection || connection.closed) {
      return null
    }
    return readCodexSharedOpenWork(this.limited(connection))
  }
}

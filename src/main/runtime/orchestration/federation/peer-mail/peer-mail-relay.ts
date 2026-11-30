import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { federationRelayRetryDelayMs } from '../relay/federation-relay-scheduler'
import { HeldPeerConversations } from './held-peer-conversations'
import { PulledPeerMail } from './peer-mail-item-import'
import { importPeerMailBatch } from './peer-mail-batch'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../environment-transport'
import { peerMailRelayEnvironments, peerMailRelayWants } from './peer-mail-relay-environments'
import { dueRemoteResendsNow } from '../../db/remote-owned/remote-run-links'
import { resendOwedRemoteActions } from '../remote-owned/remote-owed-actions'
import { isRemoteServerUnreachable } from '../remote-owned/remote-server-unreachable'
import { retryRemoteAskNotices } from '../../../rpc/methods/orchestration/messaging/remote-ask-notices'
import { settleRemovedPairedServer, settleRepairedServer } from './paired-server-changes'
import * as asksLoop from '../paired-server-asks/paired-server-asks-loop'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'

// Under the relay edge's idle cutoff, so an idle pull ends by itself instead of being dropped.
const PULL_WAIT_MS = 20_000
const PULL_TIMEOUT_MS = PULL_WAIT_MS + 15_000
const ACK_TIMEOUT_MS = 15_000
const PREPARE_TIMEOUT_MS = 15_000
const ATTEMPT_TIMEOUT_MS = PREPARE_TIMEOUT_MS + PULL_TIMEOUT_MS + ACK_TIMEOUT_MS

/** What this Orca's pull loop last heard from a paired server; nothing until its first pull settles. */
export type PeerServerAnswerStatus = {
  /** When the server last answered a pull (an idle pull answers after its wait). */
  answeredAt?: number
  /** Set while pulls get no answer at all; cleared by the next answer. */
  unreachableSince?: number
  /** The last relay attempt failed before it could finish processing the pull. */
  syncError?: string
}

// Named on a server that sends this computer asks; `forceOnce` pulls once with no reason, to announce.
type Loop = asksLoop.PairedServerAsksHolder & {
  lifetime: AbortController
  serverName: string
  resending: boolean
  held: HeldPeerConversations
}

/** One pull loop per paired server this Orca opened conversations with or coordinates Runs on. The
 *  server never dials back: each pull waits there for queued items, imports them, then acknowledges
 *  them. Stops and cancels this Orca owes the server go out on the same loop. */
export class PeerMailRelay {
  private readonly loops = new Map<string, Loop>()
  private readonly answers = new Map<string, PeerServerAnswerStatus>()
  private unwatch: (() => void) | null = null
  private db: OrchestrationDb | undefined

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly transport: () => OrchestrationEnvironmentTransport | null
  ) {}

  ensure(targetEnvironmentId?: string, options: { forceOnce?: boolean } = {}): void {
    const transport = this.transport()
    if (!transport) {
      return
    }
    const db = this.runtime.getOrchestrationDb()
    if (this.db !== db) {
      this.stop()
      this.db = db
    }
    this.unwatch ??= asksLoop.watchPairedServers(this.runtime, db, transport, (id) =>
      this.ensure(id, { forceOnce: true })
    )
    for (const environmentId of targetEnvironmentId === undefined
      ? peerMailRelayEnvironments(db)
      : [targetEnvironmentId]) {
      const current = this.loops.get(environmentId)
      if (current) {
        // A running loop announces on its next pull, under what the server says now.
        current.forceOnce ||= options.forceOnce
        current.asksStale ||= options.forceOnce
        continue
      }
      const loop: Loop = {
        db,
        lifetime: new AbortController(),
        serverName: environmentId,
        resending: false,
        held: new HeldPeerConversations(),
        forceOnce: options.forceOnce
      }
      this.loops.set(environmentId, loop)
      void this.run(environmentId, loop)
    }
  }

  answerStatus(environmentId: string): PeerServerAnswerStatus | undefined {
    return this.answers.get(environmentId)
  }

  stop(): void {
    this.unwatch?.()
    this.unwatch = null
    for (const loop of this.loops.values()) {
      loop.lifetime.abort()
      asksLoop.endPairedServerAsks(this.runtime, loop.asks)
    }
    this.loops.clear()
    this.answers.clear()
    this.db = undefined
  }

  private isCurrent(environmentId: string, loop: Loop): boolean {
    return (
      !loop.lifetime.signal.aborted &&
      this.loops.get(environmentId) === loop &&
      this.runtime.getOrchestrationDb() === loop.db
    )
  }

  private async run(environmentId: string, loop: Loop): Promise<void> {
    let failures = 0
    const lifetime = loop.lifetime.signal
    // Ends with its last reason to pull; a later conversation or link starts a new loop through ensure().
    while (
      this.isCurrent(environmentId, loop) &&
      (loop.forceOnce || peerMailRelayWants(loop.db, environmentId))
    ) {
      try {
        const heldUntil = await this.attempt(environmentId, loop)
        if (!this.isCurrent(environmentId, loop)) {
          break
        }
        loop.forceOnce = false
        asksLoop.afterPairedServerPull(this.runtime, loop.asks)
        retryRemoteAskNotices(environmentId)
        if (failures > 0) {
          // The server answers again: what this Orca owes it goes out now, not after its backoff.
          dueRemoteResendsNow(loop.db, environmentId)
          this.resendOwed(environmentId, loop)
          loop.asksStale = true
        }
        const status = this.answers.get(environmentId)
        if (status?.syncError) {
          this.answers.set(environmentId, { answeredAt: status.answeredAt })
        }
        failures = 0
        if (heldUntil > Date.now()) {
          await delayUnlessAborted(heldUntil - Date.now(), lifetime)
        }
      } catch (error) {
        if (!this.isCurrent(environmentId, loop)) {
          break
        }
        const syncError = error instanceof Error ? error.message || error.name : String(error)
        const known = this.answers.get(environmentId)
        this.answers.set(environmentId, {
          ...known,
          syncError,
          ...(isRemoteServerUnreachable(error)
            ? { unreachableSince: known?.unreachableSince ?? Date.now() }
            : {})
        })
        if (failures === 0) {
          console.warn(`[orchestration] Report sync from ${environmentId} failed:`, syncError)
        }
        const removed = await this.isEnvironmentRemoved(environmentId, lifetime)
        if (!this.isCurrent(environmentId, loop)) {
          break
        }
        if (removed) {
          // A removed server cannot answer for its Runs' work again; their Tasks here fail with why.
          try {
            settleRemovedPairedServer(this.runtime, loop.db, environmentId, loop.serverName)
          } catch (error) {
            console.warn(
              `[orchestration] Settling the Runs on removed server ${environmentId} failed:`,
              error
            )
          }
          break
        }
        failures += 1
        await delayUnlessAborted(federationRelayRetryDelayMs(failures), lifetime)
      }
    }
    asksLoop.endPairedServerAsks(this.runtime, loop.asks)
    if (this.loops.get(environmentId) === loop) {
      this.loops.delete(environmentId)
    }
  }

  /** A store read error keeps the loop retrying rather than ending it. */
  private async isEnvironmentRemoved(
    environmentId: string,
    lifetime: AbortSignal
  ): Promise<boolean> {
    try {
      return (
        (await waitForPromiseWithSignal(
          Promise.resolve(this.transport()?.hasEnvironment?.(environmentId)),
          AbortSignal.any([lifetime, AbortSignal.timeout(PREPARE_TIMEOUT_MS)])
        )) === false
      )
    } catch {
      return false
    }
  }

  private async attempt(environmentId: string, loop: Loop): Promise<number> {
    const deadline = new AbortController()
    const signal = AbortSignal.any([loop.lifetime.signal, deadline.signal])
    const timer = setTimeout(() => {
      deadline.abort(
        new RemoteRuntimeClientError('runtime_timeout', 'Timed out syncing worker reports.')
      )
    }, ATTEMPT_TIMEOUT_MS).unref()
    try {
      return await this.pullOnce(environmentId, loop, signal)
    } finally {
      clearTimeout(timer)
    }
  }

  private async pullOnce(environmentId: string, loop: Loop, signal: AbortSignal): Promise<number> {
    // A re-pair is noticed here, not only by the next call through a link: its held Tasks fail now.
    const server = await waitForPromiseWithSignal(
      this.runtime.resolveOrchestrationWorkerServer(environmentId),
      signal
    )
    throwIfSignalAborted(signal)
    loop.serverName = server.name
    settleRepairedServer(this.runtime, loop.db, server)
    await asksLoop.refreshPairedServerAsks(
      this.runtime,
      loop,
      server,
      this.transport(),
      signal,
      loop.lifetime.signal
    )
    throwIfSignalAborted(signal)
    this.resendOwed(environmentId, loop)
    const { holdBack, waitMs } = loop.held.forPull(Date.now(), PULL_WAIT_MS)
    const response = await this.call(
      server,
      'orchestration.peerMailPull',
      {
        waitMs,
        ...(holdBack.length > 0 ? { holdBack } : {}),
        ...asksLoop.pairedServerPullParams(this.runtime, loop.db, loop.asks)
      },
      PULL_TIMEOUT_MS,
      signal
    )
    throwIfSignalAborted(signal)
    this.answers.set(environmentId, {
      answeredAt: Date.now(),
      syncError: this.answers.get(environmentId)?.syncError
    })
    asksLoop.notePairedServerAnswer(loop.db, loop.asks, response)
    const { items } = PulledPeerMail.parse(response)
    if (items.length === 0) {
      return 0
    }
    const { acknowledgments, skipped } = await importPeerMailBatch(
      this.runtime,
      loop.db,
      environmentId,
      items,
      loop.held,
      loop.asks,
      signal
    )
    if (acknowledgments.length > 0) {
      await this.call(
        server,
        'orchestration.peerMailAck',
        { acknowledgments },
        ACK_TIMEOUT_MS,
        signal
      )
    }
    const now = Date.now()
    return skipped ? now + loop.held.msUntilDue(skipped, now, PULL_WAIT_MS) : 0
  }

  private call(
    server: OrchestrationWorkerServer,
    method: 'orchestration.peerMailPull' | 'orchestration.peerMailAck',
    params: unknown,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<unknown> {
    throwIfSignalAborted(signal)
    return waitForPromiseWithSignal(
      this.runtime.callOrchestrationWorkerServer(
        server.environmentId,
        method,
        params,
        timeoutMs,
        undefined,
        { signal, expectedEnvironmentPairingRevision: server.pairingRevision }
      ),
      signal
    )
  }

  /** Stops and cancels owed to the server go out beside the pull, one batch at a time, so a slow answer never holds mail back. */
  private resendOwed(environmentId: string, loop: Loop): void {
    if (loop.resending) {
      return
    }
    loop.resending = true
    void resendOwedRemoteActions(this.runtime, loop.db, environmentId, {
      signal: loop.lifetime.signal
    })
      .catch((error: unknown) => {
        console.warn(`[orchestration] Owed actions for ${environmentId} failed:`, error)
      })
      .finally(() => {
        loop.resending = false
      })
  }
}

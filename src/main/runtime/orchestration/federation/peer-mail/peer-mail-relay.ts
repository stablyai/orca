import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { PulledPeerMail } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { federationRelayRetryDelayMs } from '../relay/federation-relay-scheduler'
import { HeldPeerConversations } from './held-peer-conversations'
import { storePulledPeerReply, type PeerReplySource } from './peer-reply-store'
import { sharedHostOwner } from '../paired-server-asks/paired-server-display-name'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import { peerMailRelayEnvironments } from './peer-mail-relay-environments'
import * as listeningPull from './peer-mail-listening-pull'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import * as remoteRunLinks from '../../db/remote-owned/remote-run-links'
import {
  resendOwedRemoteActions,
  sendOwedRemoteTaskSettlements
} from '../remote-owned/remote-owed-actions'
import { remoteServerName } from '../remote-owned/remote-owned-reads'
import { isRemoteServerUnreachable } from '../remote-owned/remote-server-unreachable'
import * as asksLoop from '../paired-server-asks/paired-server-asks-loop'
import { knownServerAsksSupport } from '../paired-server-asks/paired-server-asks-pull'
import { peerMailAcknowledgment } from '../../db/peer-runs/peer-worker-reports'

// Under the relay edge's idle cutoff, so an idle pull ends by itself instead of being dropped.
const PULL_WAIT_MS = 20_000
const PULL_TIMEOUT_MS = PULL_WAIT_MS + 15_000

/** What this Orca's pull loop last heard from a paired server; nothing until its first pull settles. */
export type PeerServerAnswerStatus = {
  /** When the server last answered a pull (an idle pull answers after its wait). */
  answeredAt?: number
  /** Set while pulls get no answer at all; cleared by the next answer. */
  unreachableSince?: number
}

// Named on a server that sends this computer asks; `forceOnce` pulls once with no reason, to announce.
type Loop = asksLoop.PairedServerAsksHolder & {
  stopped: boolean
  resending: boolean
  settling: boolean
  /** Where the next batch of settled Tasks starts. */
  settleAfter: number
  held: HeldPeerConversations
  /** Asked for while its pull was out: a loop that then retires as unreachable starts again. */
  restart?: boolean
}

/** One pull loop per paired server this Orca opened conversations with or coordinates Runs on. The
 *  server never dials back: each pull waits there for queued items, imports them, then acknowledges
 *  them. Stops and cancels this Orca owes the server go out on the same loop. */
export class PeerMailRelay {
  private readonly loops = new Map<string, Loop>()
  private readonly answers = new Map<string, PeerServerAnswerStatus>()
  private unwatch: (() => void) | null = null
  // Advanced by stop(), so a watch's announcement still in flight never starts a loop after it.
  private generation = 0

  constructor(
    private readonly runtime: OrcaRuntimeService,
    private readonly transport: () => OrchestrationEnvironmentTransport | null
  ) {}

  ensure(targetEnvironmentId?: string, options: { forceOnce?: boolean } = {}): void {
    const transport = this.transport()
    if (!transport) {
      return
    }
    const generation = this.generation
    this.unwatch ??= asksLoop.watchPairedServers(this.runtime, transport, (id, o) => {
      if (generation === this.generation) {
        this.ensure(id, o)
      }
    })
    const db = this.runtime.parts.orchestration.getOrchestrationDb()
    for (const environmentId of targetEnvironmentId === undefined
      ? peerMailRelayEnvironments(db)
      : [targetEnvironmentId]) {
      const current = this.loops.get(environmentId)
      if (current && !current.stopped && current.db === db) {
        // A running loop announces on its next pull, under what the server says now.
        current.forceOnce ||= options.forceOnce
        current.asksStale ||= options.forceOnce
        current.restart = true
        continue
      }
      const loop: Loop = {
        db,
        stopped: false,
        resending: false,
        settling: false,
        settleAfter: 0,
        held: new HeldPeerConversations(),
        forceOnce: options.forceOnce
      }
      this.loops.set(environmentId, loop)
      void this.run(environmentId, loop)
    }
  }

  /** Looks at every paired server again, as when the relay starts: an agent here became able to
   *  take an ask after the relay's first look. */
  listen(): void {
    this.unwatch?.()
    this.unwatch = null
    this.ensure()
  }

  answerStatus(environmentId: string): PeerServerAnswerStatus | undefined {
    return this.answers.get(environmentId)
  }

  stop(): void {
    this.generation += 1
    this.unwatch?.()
    this.unwatch = null
    for (const loop of this.loops.values()) {
      loop.stopped = true
      // Told now: a stopped loop's pull may wait out its full timeout first.
      asksLoop.endPairedServerAsks(this.runtime, loop.asks)
    }
    this.loops.clear()
  }

  private isCurrent(environmentId: string, loop: Loop): boolean {
    return (
      !loop.stopped &&
      this.loops.get(environmentId) === loop &&
      this.runtime.parts.orchestration.getOrchestrationDb() === loop.db
    )
  }

  private async run(environmentId: string, loop: Loop): Promise<void> {
    let failures = 0
    // Named while it is still paired, so a removal can say which server went.
    const serverName = await remoteServerName(this.runtime, environmentId)
    let unreachable = false
    // Ends with its last reason to pull; a later conversation or link starts a new loop through
    // ensure(), and a capable server turning verified starts its listening again.
    while (
      this.isCurrent(environmentId, loop) &&
      listeningPull.peerMailLoopWants(this.runtime, loop, environmentId)
    ) {
      loop.restart = false
      try {
        await this.pullOnce(environmentId, loop)
        if (!this.isCurrent(environmentId, loop)) {
          break
        }
        this.settleTasks(environmentId, loop)
        loop.forceOnce = false
        asksLoop.afterPairedServerPull(this.runtime, loop.asks)
        const { retryRemoteAskNotices } =
          await import('../../../rpc/methods/orchestration/messaging/remote-ask-notices')
        if (!this.isCurrent(environmentId, loop)) {
          break
        }
        retryRemoteAskNotices(environmentId)
        if (failures > 0) {
          // The server answers again: what this Orca owes it goes out now, not after its backoff.
          remoteRunLinks.dueRemoteResendsNow(loop.db, environmentId)
          this.resendOwed(environmentId, loop)
          loop.asksStale = true
        }
        failures = 0
      } catch (error) {
        // Removal first: a listening pull to a removed server fails as unreachable too.
        if (await this.isEnvironmentRemoved(environmentId)) {
          // A removed server cannot answer for its Runs' work again; their Tasks here fail with why.
          try {
            const { settleRemovedPairedServer } = await import('./paired-server-changes')
            settleRemovedPairedServer(this.runtime, loop.db, environmentId, serverName)
          } catch (error) {
            console.warn(
              `[orchestration] Settling the Runs on removed server ${environmentId} failed:`,
              error
            )
          }
          break
        }
        unreachable = listeningPull.listeningPullUnreachable(loop, error)
        if (unreachable) {
          break
        }
        if (failures === 0) {
          console.warn(
            `[orchestration] Peer mail pull failed for ${environmentId}. Retrying.`,
            error instanceof Error ? error.message : error
          )
        }
        failures += 1
        await new Promise<void>((resolve) => {
          setTimeout(resolve, federationRelayRetryDelayMs(failures)).unref?.()
        })
      }
    }
    asksLoop.endPairedServerAsks(this.runtime, loop.asks, { unreachable })
    if (this.loops.get(environmentId) === loop) {
      this.loops.delete(environmentId)
      // A connection that became ready while this pull was refused: listen on it now.
      if (unreachable && loop.restart && !loop.stopped) {
        this.ensure(environmentId, { forceOnce: loop.forceOnce })
      }
    }
  }

  /** A store read error keeps the loop retrying rather than ending it. */
  private async isEnvironmentRemoved(environmentId: string): Promise<boolean> {
    try {
      return (await this.transport()?.hasEnvironment?.(environmentId)) === false
    } catch {
      return false
    }
  }

  private async pullOnce(environmentId: string, loop: Loop): Promise<void> {
    // A re-pair is noticed here, not only by the next call through a link: its held Tasks fail now.
    const [server, { settleRepairedServer }] = await Promise.all([
      this.runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId),
      import('./paired-server-changes')
    ])
    settleRepairedServer(this.runtime, loop.db, server)
    await asksLoop.refreshPairedServerAsks(this.runtime, loop, server, this.transport())
    this.resendOwed(environmentId, loop)
    const { holdBack, waitMs } = loop.held.forPull(Date.now(), PULL_WAIT_MS)
    const response = await this.runtime.parts.orchestration
      .callOrchestrationWorkerServer(
        environmentId,
        'orchestration.peerMailPull',
        {
          waitMs,
          checkWorkerReports: true,
          ...(holdBack.length > 0 ? { holdBack } : {}),
          ...asksLoop.pairedServerPullParams(this.runtime, loop.db, loop.asks)
        },
        PULL_TIMEOUT_MS,
        undefined,
        {
          ...listeningPull.peerMailPullSend(loop, environmentId),
          expectedEnvironmentPairingRevision: server.pairingRevision
        }
      )
      .catch((error: unknown) => {
        if (isRemoteServerUnreachable(error)) {
          const known = this.answers.get(environmentId)
          this.answers.set(environmentId, {
            ...known,
            unreachableSince: known?.unreachableSince ?? Date.now()
          })
        }
        throw error
      })
    this.answers.set(environmentId, { answeredAt: Date.now() })
    if (!this.isCurrent(environmentId, loop)) {
      return
    }
    asksLoop.notePairedServerAnswer(loop.db, loop.asks, response)
    const { items, workerReports = [] } = PulledPeerMail.parse(response)
    if (items.length === 0 && !workerReports.length) {
      return
    }
    const through = new Map<string, number>()
    const stuck = new Map<string, unknown>()
    // One clock for the batch, and a held conversation stays skipped to its end: none of its later
    // items is imported, so the ack never passes the item it is waiting to retry.
    const now = Date.now()
    const heldBack = new Set<string>()
    let onlyHeldBack = true
    for (const item of items) {
      // An item that cannot be read holds back its own conversation only; the others keep moving.
      if (stuck.has(item.conversationId) || heldBack.has(item.conversationId)) {
        continue
      }
      if (loop.held.isWaiting(item.conversationId, now)) {
        heldBack.add(item.conversationId)
        continue
      }
      onlyHeldBack = false
      try {
        const stored = (await asksLoop.importAsk(this.runtime, loop.db, loop.asks, item))
          ? undefined
          : await this.importItem(loop.db, environmentId, item, {
              verifiedHostId: server.sharedHost
                ? undefined
                : (loop.asks?.serverInstallationId ??
                  knownServerAsksSupport(this.runtime, server)?.serverInstallationId),
              ...(server.sharedHost ? { teammate: sharedHostOwner(environmentId) } : {})
            })
        // Wake before the ack: a replay after a failed ack finds the row stored and stays quiet.
        if (stored?.type === 'escalation') {
          this.runtime.parts.mail.notifyCommittedEscalation(stored.to, item.messageId)
        } else if (stored) {
          this.runtime.parts.mail.notifyMessageArrived(stored.to, stored.type)
        }
      } catch (error) {
        stuck.set(item.conversationId, error)
        loop.held.failed(item.conversationId, now)
        remoteRunLinks.noteRemoteRunLinkError(loop.db, item.conversationId, error)
        continue
      }
      loop.held.read(item.conversationId)
      through.set(
        item.conversationId,
        Math.max(through.get(item.conversationId) ?? 0, item.sequence)
      )
    }
    if (through.size > 0) {
      // An open card for what these answer reads them now.
      this.runtime.parts.mail.notifyPeerMailReturned()
    }
    const pin = remoteRunLinks.remoteServerPin(server)
    const ack = await peerMailAcknowledgment(loop.db, pin, through, workerReports)
    if (ack && this.isCurrent(environmentId, loop)) {
      await this.runtime.parts.orchestration.callOrchestrationWorkerServer(
        environmentId,
        'orchestration.peerMailAck',
        ack,
        15_000,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )
    }
    const [failure] = stuck.values()
    if (failure !== undefined) {
      console.warn(
        `[orchestration] Holding back ${stuck.size} conversation(s) from ${environmentId}:`,
        failure instanceof Error ? failure.message : failure
      )
    }
    if (items.length && onlyHeldBack) {
      // Only conversations still waiting came back (an older server, or past the cap): no hot re-pull.
      await loop.held.untilFirstDue(heldBack, now, PULL_WAIT_MS)
    }
  }

  /** Stops and cancels owed to the server go out beside the pull, one batch at a time, so a slow answer never holds mail back. */
  private resendOwed(environmentId: string, loop: Loop): void {
    if (loop.resending) {
      return
    }
    loop.resending = true
    void resendOwedRemoteActions(this.runtime, loop.db, environmentId)
      .catch((error: unknown) => {
        console.warn(`[orchestration] Owed actions for ${environmentId} failed:`, error)
      })
      .finally(() => {
        loop.resending = false
      })
  }

  /** Tasks settled here go out after a pull, once what the server said about them is imported. */
  private settleTasks(environmentId: string, loop: Loop): void {
    if (loop.settling) {
      return
    }
    loop.settling = true
    void sendOwedRemoteTaskSettlements(this.runtime, loop.db, environmentId, loop.settleAfter)
      .then((next) => {
        loop.settleAfter = next
      })
      .catch((error: unknown) => {
        console.warn(`[orchestration] Settling Tasks on ${environmentId} failed:`, error)
      })
      .finally(() => {
        loop.settling = false
      })
  }

  /** A Run this Orca coordinates there owns its conversation's items; any other is a peer-mail reply. */
  private async importItem(
    db: OrchestrationDb,
    environmentId: string,
    item: z.infer<typeof PulledPeerMail>['items'][number],
    replyOptions?: PeerReplySource
  ): Promise<{ to: string; type: MessageRow['type'] } | undefined> {
    if (remoteRunLinks.getRemoteRunLink(db, item.conversationId)) {
      const [server, { deletedCoordinatorChat }] = await Promise.all([
        this.runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId),
        import('../../../rpc/methods/orchestration/messaging/deleted-coordinator-chat')
      ])
      return importRemoteOwnedItem(db, remoteRunLinks.remoteServerPin(server), item, {
        name: server.name,
        notify: (handle, type) => this.runtime.parts.mail.notifyMessageArrived(handle, type),
        deletedChat: deletedCoordinatorChat
      })
    }
    const stored = storePulledPeerReply(this.runtime, db, environmentId, item, replyOptions)
    return stored ? { to: stored.to_handle, type: stored.type } : undefined
  }
}

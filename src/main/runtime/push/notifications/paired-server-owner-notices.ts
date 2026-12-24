// A paired server's owner notices (a bot asking, a run that couldn't finish) reach only the phones it
// pushes itself, and phones paired to this desktop register their push here. So this desktop follows
// each paired server's notifications stream and repeats its owner notices as its own, tagged with the
// server so a tap opens the item there.
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayHostWatch
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  relayHostFence
} from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OwnerNotice } from './runtime-mobile-notification-controller'
import {
  readServerOwnerNotice,
  ServerNoticeReplay,
  ServerNoticeStreamMetadata
} from './paired-server-owner-notice-event'

export { readServerOwnerNotice } from './paired-server-owner-notice-event'

// A server in contact whose stream dropped is retried at this pace, doubling to the cap.
const RETRY_MS = 30_000
const RETRY_CAP_MS = 10 * 60_000
const SEEN_LIMIT = 500

export type ServerHost = `runtime:${string}`

export type RelayedOwnerNotice = OwnerNotice & { executionHost: ServerHost }

export type PairedServerOwnerNoticeDeps = {
  hosts: MobileDesktopRelayHosts
  notify: (notice: RelayedOwnerNotice) => void
  /** The server retired a notice it sent: retire this desktop's copy. */
  dismiss: (notificationId: string, executionHost: ServerHost) => void
  now?: () => number
}

type RecoveryCursor = { sequence: number; epoch: string }

type ServerWatch = {
  fence: string
  watch: MobileDesktopRelayHostWatch | null
  opening: boolean
  lastSeq: number | null
  lastEpoch: string | null
  recovery: RecoveryCursor | null
  recovering: RecoveryCursor | null
}

export class PairedServerOwnerNotices {
  private readonly servers = new Map<string, ServerWatch>()
  private readonly seen = new Set<string>()
  private stopped = false
  private reconciling: Promise<void> | null = null
  private again = false
  private readonly stops: (() => void)[] = []
  private retry: ReturnType<typeof setTimeout> | null = null
  private failures = 0

  constructor(private readonly deps: PairedServerOwnerNoticeDeps) {}

  start(): () => void {
    const { hosts } = this.deps
    if (!hosts.watchNotices) {
      return () => {}
    }
    this.stops.push(hosts.onStatusChanged(() => this.reconcile()))
    if (hosts.onCatalogChanged) {
      this.stops.push(hosts.onCatalogChanged(() => this.reconcile()))
    }
    this.stops.push(() => {
      if (this.retry) {
        clearTimeout(this.retry)
      }
    })
    this.reconcile()
    return () => this.stop()
  }

  stop(): void {
    this.stopped = true
    this.stops.splice(0).forEach((stop) => stop())
    for (const server of this.servers.values()) {
      server.watch?.close()
    }
    this.servers.clear()
  }

  private reconcile(): void {
    if (this.stopped) {
      return
    }
    if (this.reconciling) {
      this.again = true
      return
    }
    this.reconciling = this.reconcileOnce()
      .catch((error: unknown) => console.warn('[owner-notices] could not list servers', error))
      .finally(() => {
        this.reconciling = null
        if (this.again) {
          this.again = false
          this.reconcile()
        }
      })
  }

  private async reconcileOnce(): Promise<void> {
    const listing = await this.deps.hosts.list()
    if (this.stopped) {
      return
    }
    const listed = new Set<string>()
    for (const host of describeRelayHostListing(listing)) {
      const { environmentId, identity } = host
      listed.add(environmentId)
      const fence = relayHostFence(identity)
      let server = this.servers.get(environmentId)
      if (server && server.fence !== fence) {
        server.watch?.close()
        this.servers.delete(environmentId)
        server = undefined
      }
      // Only a server already in contact: following one must never dial or wake it.
      if (host.health !== 'available') {
        server?.watch?.close()
        if (server) {
          server.watch = null
        }
        continue
      }
      if (!server) {
        server = {
          fence,
          watch: null,
          opening: false,
          lastSeq: null,
          lastEpoch: null,
          recovery: null,
          recovering: null
        }
        this.servers.set(environmentId, server)
      }
      if (!server.opening && !server.watch?.current()) {
        this.open(environmentId, identity, server)
      } else if (server.watch?.current()) {
        void this.replayMissed(environmentId, server, toRuntimeExecutionHostId(environmentId))
      }
    }
    for (const [environmentId, server] of this.servers) {
      if (!listed.has(environmentId)) {
        server.watch?.close()
        this.servers.delete(environmentId)
      }
    }
  }

  private open(
    environmentId: string,
    identity: { pairingRevision: number; runtimeId: string | null },
    server: ServerWatch
  ): void {
    const watchNotices = this.deps.hosts.watchNotices
    if (!watchNotices) {
      return
    }
    server.opening = true
    server.watch?.close()
    server.watch = null
    const executionHost = toRuntimeExecutionHostId(environmentId)
    const owned = (): boolean => !this.stopped && this.servers.get(environmentId) === server
    watchNotices({ environmentId }, identity, {
      onEvent: (event) => {
        if (owned()) {
          this.receive(environmentId, server, executionHost, event)
        }
      },
      onClose: () => {
        if (owned()) {
          server.watch = null
          this.retryLater()
        }
      }
    })
      .then((watch) => {
        server.opening = false
        if (owned()) {
          server.watch = watch
        } else {
          watch.close()
        }
      })
      .catch((error: unknown) => {
        server.opening = false
        console.warn('[owner-notices] could not follow server notices', error)
        this.retryLater()
      })
  }

  /** One pending retry for every dropped stream; status changes still reconcile at once. */
  private retryLater(): void {
    if (this.stopped || this.retry) {
      return
    }
    const delay = Math.min(RETRY_MS * 2 ** this.failures, RETRY_CAP_MS)
    this.failures += 1
    this.retry = setTimeout(() => {
      this.retry = null
      this.reconcile()
    }, delay)
    this.retry.unref?.()
  }

  private receive(
    environmentId: string,
    server: ServerWatch,
    executionHost: ServerHost,
    event: unknown
  ): void {
    this.failures = 0
    const metadata = ServerNoticeStreamMetadata.safeParse(event)
    if (metadata.success) {
      const rec = metadata.data
      if (rec.type === 'ready' && typeof rec.epoch === 'string') {
        const { lastSeq, lastEpoch } = server
        server.lastEpoch = rec.epoch
        if (lastEpoch !== rec.epoch) {
          server.lastSeq = null
        }
        if (lastSeq !== null && lastEpoch !== null) {
          server.recovery = { ...(server.recovery ?? { sequence: lastSeq, epoch: lastEpoch }) }
          void this.replayMissed(environmentId, server, executionHost)
        } else if (typeof rec.lastSeq === 'number' && Number.isSafeInteger(rec.lastSeq)) {
          server.lastSeq = Math.max(server.lastSeq ?? 0, rec.lastSeq)
        }
        return
      }
      if (
        rec.notificationEpoch === server.lastEpoch &&
        typeof rec.notificationSeq === 'number' &&
        Number.isSafeInteger(rec.notificationSeq)
      ) {
        server.lastSeq = Math.max(server.lastSeq ?? 0, rec.notificationSeq)
      }
    }
    const notice = readServerOwnerNotice(event, executionHost, this.deps.now?.() ?? Date.now())
    if (!notice) {
      return
    }
    if ('dismiss' in notice) {
      this.deps.dismiss(notice.dismiss, executionHost)
      return
    }
    const { sequence, epoch, emittedAt, ...relayed } = notice
    const key = JSON.stringify([
      executionHost,
      epoch ?? server.lastEpoch,
      sequence ?? notice.id,
      sequence === undefined ? emittedAt : undefined
    ])
    if (this.seen.has(key)) {
      return
    }
    this.seen.add(key)
    if (this.seen.size > SEEN_LIMIT) {
      this.seen.delete(this.seen.values().next().value!)
    }
    this.deps.notify({ ...relayed, relayCooldownKey: key })
  }

  private async replayMissed(
    environmentId: string,
    server: ServerWatch,
    executionHost: ServerHost
  ): Promise<void> {
    const cursor = server.recovery
    if (!cursor || server.recovering === cursor) {
      return
    }
    server.recovering = cursor
    const reply = await this.deps.hosts
      .call(
        { environmentId },
        'notifications.getMissedSince',
        { lastSeenSeq: cursor.sequence, epoch: cursor.epoch, includeDesktopSuppressed: true },
        { timeoutMs: 10_000, background: true }
      )
      .catch(() => null)
    if (server.recovering === cursor) {
      server.recovering = null
    }
    if (this.stopped || this.servers.get(environmentId) !== server || server.recovery !== cursor) {
      return
    }
    const replay = ServerNoticeReplay.safeParse(reply?.ok ? reply.result : null)
    if (!replay.success || (replay.data.epoch && replay.data.epoch !== server.lastEpoch)) {
      this.retryLater()
      return
    }
    for (const missed of replay.data.notifications) {
      this.receive(environmentId, server, executionHost, missed)
    }
    server.recovery = null
  }
}

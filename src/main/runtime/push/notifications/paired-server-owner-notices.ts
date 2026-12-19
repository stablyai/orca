// A paired server's owner notices (a bot asking, a run that couldn't finish) reach only the phones it
// pushes itself, and phones paired to this desktop register their push here. So this desktop follows
// each paired server's notifications stream and repeats its owner notices as its own, tagged with the
// server so a tap opens the item there.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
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

// A server in contact whose stream dropped is retried at this pace, doubling to the cap.
const RETRY_MS = 30_000
const RETRY_CAP_MS = 10 * 60_000
const SEEN_LIMIT = 500
// A notice older than this is history the stream replayed, not news.
const STALE_MS = 10 * 60_000

type ServerHost = `runtime:${string}`

export type RelayedOwnerNotice = OwnerNotice & { executionHost: ServerHost }

export type PairedServerOwnerNoticeDeps = {
  hosts: MobileDesktopRelayHosts
  notify: (notice: RelayedOwnerNotice) => void
  /** The server retired a notice it sent: retire this desktop's copy. */
  dismiss: (notificationId: string, executionHost: ServerHost) => void
  now?: () => number
}

type ServerWatch = {
  fence: string
  watch: MobileDesktopRelayHostWatch | null
  opening: boolean
  lastSeq: number | null
  lastEpoch: string | null
}

const ServerNoticeEvent = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    notificationId: z.string().min(1),
    executionHost: z.unknown().optional(),
    source: z.string().optional(),
    attentionKey: z.string().optional(),
    title: z.string().optional(),
    body: z.string().optional(),
    emittedAt: z.number().optional(),
    worktreeId: z.string().optional(),
    paneKey: z.string().optional()
  })
)

/** A server's own owner notice: what `dispatchOwnerNotice` sends, never one it relays itself. */
export function readServerOwnerNotice(
  event: unknown,
  executionHost: ServerHost,
  now: number
): RelayedOwnerNotice | { dismiss: string } | null {
  const parsed = ServerNoticeEvent.safeParse(event)
  if (!parsed.success || parsed.data.executionHost !== undefined) {
    return null
  }
  const { type, notificationId: id, title, emittedAt, worktreeId, paneKey } = parsed.data
  if (type === 'dismiss') {
    return { dismiss: id }
  }
  if (
    type !== 'notification' ||
    parsed.data.source !== 'plugin' ||
    parsed.data.attentionKey !== id ||
    !title ||
    (emittedAt !== undefined && now - emittedAt > STALE_MS)
  ) {
    return null
  }
  return {
    id,
    title,
    body: parsed.data.body ?? '',
    executionHost,
    ...(worktreeId ? { worktreeId } : {}),
    ...(paneKey ? { paneKey } : {})
  }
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
        server = { fence, watch: null, opening: false, lastSeq: null, lastEpoch: null }
        this.servers.set(environmentId, server)
      }
      if (!server.opening && !server.watch?.current()) {
        this.open(environmentId, identity, server)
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
    if (event && typeof event === 'object') {
      const rec = event as Record<string, unknown>
      if (rec.type === 'ready' && typeof rec.epoch === 'string') {
        const { lastSeq, lastEpoch } = server
        server.lastEpoch = rec.epoch
        if (lastSeq !== null && lastEpoch !== null) {
          void this.replayMissed(environmentId, server, executionHost, lastSeq, lastEpoch)
        }
        return
      }
      if (typeof rec.seq === 'number' && Number.isFinite(rec.seq)) {
        server.lastSeq = Math.max(server.lastSeq ?? 0, rec.seq)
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
    const key = `${executionHost}\0${notice.id}`
    if (this.seen.has(key)) {
      return
    }
    this.seen.add(key)
    if (this.seen.size > SEEN_LIMIT) {
      this.seen.delete(this.seen.values().next().value!)
    }
    this.deps.notify(notice)
  }

  private async replayMissed(
    environmentId: string,
    server: ServerWatch,
    executionHost: ServerHost,
    lastSeenSeq: number,
    epoch: string
  ): Promise<void> {
    const reply = await this.deps.hosts
      .call(
        { environmentId },
        'notifications.getMissedSince',
        { lastSeenSeq, epoch, includeDesktopSuppressed: true },
        { timeoutMs: 10_000, background: true }
      )
      .catch(() => null)
    if (!reply?.ok || this.stopped || this.servers.get(environmentId) !== server) {
      return
    }
    const res = reply.result as { notifications?: unknown[]; epoch?: string } | null
    if (typeof res?.epoch === 'string') {
      server.lastEpoch = res.epoch
    }
    for (const missed of res?.notifications ?? []) {
      this.receive(environmentId, server, executionHost, missed)
    }
  }
}

import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  createKeyedTrailingEdgeCoalescer,
  type KeyedTrailingEdgeCoalescer
} from '../client/events/keyed-trailing-edge-coalescer'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayHostWatch
} from './mobile-desktop-relay-hosts'
import { relayHostFence, type DescribedRelayHost } from './mobile-relay-host-descriptions'
import { HeldNotices, type HeldNotice, type RowNoticeGate } from './mobile-relay-host-held-notices'

// The server's own worktreeRowsChanged windows, so a busy agent costs the phone no more than one here would.
const ROWS_FLUSH_MS = 500
const ROWS_MAX_WAIT_MS = 2000
// An active Home observer re-reads within its 3 s floor; no follow-up read means no phone is watching.
export const UNACKNOWLEDGED_NOTICE_RELEASE_MS = 15_000
// A phone without row notices polls a server's rows every 3 s; this spans one missed poll.
export const PLAIN_POLL_WINDOW_MS = 10_000

/** The phone connection reading a server's rows, and where its release runs when it closes. */
export type RelayPhoneReader = {
  connectionId: string
  onClose: (release: () => void) => void
}

export type RelayHostRowsSources = Pick<
  MobileDesktopRelayHosts,
  'watchChanges' | 'onStatusChanged'
> & {
  /** The servers as the desktop describes them now. */
  describe: () => Promise<DescribedRelayHost[]>
  /** Decides when a coalesced notice reaches phones; absent, at once. */
  noticeGate?: RowNoticeGate
}

type OpenWatch = {
  watch: MobileDesktopRelayHostWatch | null
  closed: boolean
  ready: boolean
  // Changes may have gone unheard before the stream's ready, so its ready is announced.
  announceReady: boolean
  // performance.now() of its ready or last heard change; null until ready.
  quietSince: number | null
}

export type RelayRowsWatch = Readonly<Pick<WatchedServer, 'host'>>

type WatchedServer = {
  host: DescribedRelayHost
  connections: Set<string>
  // Phones that read its rows exact: a snapshot poller beside one reads exact too, so one fetch serves both.
  plainReaders: Set<string>
  // Null while the server's stream is down: the holds stay, and the watch reopens when it is back.
  open: OpenWatch | null
  // Spent once per hold, so a stream that readies then drops can't loop read, reopen, announce.
  earlyReadAnnounced: boolean
  // Notices waiting on a read; they outlive a reopened watch, not the hold.
  notices: HeldNotices
  // Drops the watch if no phone re-reads after an announcement (e.g. Home blurred on an older app).
  unackedReleaseTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Calls `changed` when a relayed server's agent rows change, so phones need not poll them. A server
 * is watched only while a phone connection that read its rows stays open.
 */
export class RelayHostRowsAnnouncer {
  private readonly servers = new Map<string, WatchedServer>()
  // Last plain read per server, by any phone: one without row notices holds no watch but still polls.
  private readonly plainReadAt = new Map<string, number>()
  private readonly coalescer: KeyedTrailingEdgeCoalescer
  private stopStatusWatch: (() => void) | null = null
  private disposed = false

  constructor(
    private readonly sources: RelayHostRowsSources,
    private readonly changed: (hostId: `runtime:${string}`) => void
  ) {
    this.coalescer = createKeyedTrailingEdgeCoalescer(
      (environmentId) => {
        const server = this.servers.get(environmentId)
        if (!server) {
          return
        }
        const held = this.sources.noticeGate?.(server.host, this.heldByPlainReader(server.host))
        if (held) {
          this.announceAfterRead(server.host, held, true)
        } else {
          this.announce(server)
        }
      },
      { flushMs: ROWS_FLUSH_MS, maxWaitMs: ROWS_MAX_WAIT_MS }
    )
  }

  /** A phone connection read this server's rows: watch the server until the last such connection closes. */
  hold(host: DescribedRelayHost, reader: RelayPhoneReader | undefined, plain = false): void {
    if (plain && host.rowChanges === true && !this.disposed) {
      this.plainReadAt.set(host.environmentId, performance.now())
    }
    // A server that publishes no row notices gives the watch nothing to hear; phones back it up themselves.
    if (!reader || this.disposed || host.rowChanges !== true) {
      return
    }
    const key = host.environmentId
    let server = this.servers.get(key)
    if (!server) {
      server = {
        host,
        connections: new Set(),
        plainReaders: new Set(),
        open: null,
        earlyReadAnnounced: false,
        notices: new HeldNotices(),
        unackedReleaseTimer: null
      }
      this.servers.set(key, server)
      this.stopStatusWatch ??= this.sources.onStatusChanged((contact) =>
        this.reopenReturned(contact)
      )
    }
    this.clearUnacknowledgedRelease(server)
    // A re-pair moves every phone's hold to the new watch.
    const fence = relayHostFence(host.identity)
    if (!this.watching(server) || relayHostFence(server.host.identity) !== fence) {
      this.open(server, host, false)
    }
    if (plain) {
      server.plainReaders.add(reader.connectionId)
    }
    if (server.connections.has(reader.connectionId)) {
      return
    }
    server.connections.add(reader.connectionId)
    const held = server
    reader.onClose(() => {
      held.connections.delete(reader.connectionId)
      held.plainReaders.delete(reader.connectionId)
      if (held.connections.size === 0 && this.servers.get(key) === held) {
        this.stop(key, held)
      }
    })
  }

  /** A phone navigated away from row views while staying connected: release all of its holds now. */
  release(connectionId: string): void {
    for (const [key, server] of this.servers) {
      server.plainReaders.delete(connectionId)
      if (server.connections.delete(connectionId) && server.connections.size === 0) {
        this.stop(key, server)
      }
    }
  }

  /** The phone's read fetched this server's rows: one that landed before the stream was ready may miss a change. */
  refreshed(environmentId: string): void {
    const server = this.servers.get(environmentId)
    if (server?.open && !server.open.ready && !server.earlyReadAnnounced) {
      server.earlyReadAnnounced = true
      server.open.announceReady = true
    }
  }

  /** Whether a phone that reads this server's rows exact holds its watch or polled them lately. */
  heldByPlainReader(host: DescribedRelayHost): boolean {
    const at = this.plainReadAt.get(host.environmentId)
    if (at !== undefined && performance.now() - at >= PLAIN_POLL_WINDOW_MS) {
      this.plainReadAt.delete(host.environmentId)
    }
    const recent = this.plainReadAt.has(host.environmentId)
    return recent || (this.servers.get(host.environmentId)?.plainReaders.size ?? 0) > 0
  }

  /** Since when this server's ready watch has heard no change; null when no watch vouches for its rows. */
  quietSince({ environmentId, identity }: DescribedRelayHost): number | null {
    const server = this.servers.get(environmentId)
    const sameHost = server && relayHostFence(server.host.identity) === relayHostFence(identity)
    return sameHost && this.watching(server) ? (server.open?.quietSince ?? null) : null
  }

  /**
   * Tells phones once a read publishes, if a watch under this pairing still vouches for their rows;
   * a change `held` through a floor goes out even if the read fails.
   */
  announceAfterRead(host: DescribedRelayHost, { slot, read }: HeldNotice, held = false): void {
    const server = this.servers.get(host.environmentId)
    server?.notices.after(`${relayHostFence(host.identity)}\0${slot}`, read, held, {
      vouched: () => this.quietSince(host) !== null,
      announce: () => this.announce(server),
      again: () => this.coalescer.schedule(host.environmentId)
    })
  }

  watchFor(id: string, state: 'held' | 'live'): RelayRowsWatch | undefined {
    const server = this.servers.get(id)
    return server && (state === 'held' || this.watching(server)) ? server : undefined
  }

  iconsChanged(host: DescribedRelayHost, change: 'withdraw' | 'restore' = 'restore'): void {
    this.coalescer.schedule(host.environmentId)
    if (change === 'withdraw') {
      this.coalescer.flush(host.environmentId)
    }
  }

  private announce(server: WatchedServer): void {
    this.changed(toRuntimeExecutionHostId(server.host.environmentId))
    this.armUnacknowledgedRelease(server.host.environmentId, server)
  }

  dispose(): void {
    this.disposed = true
    for (const [key, server] of this.servers) {
      this.stop(key, server)
    }
    // A polling phone's mark outlives a watch closing; it ends at its window or here.
    this.plainReadAt.clear()
    this.coalescer.dispose()
  }

  private watching(server: WatchedServer): boolean {
    return server.open !== null && server.open.watch?.current() !== false
  }

  /** A held server whose stream ended is back: watch it again, and tell phones once its stream is ready. */
  private reopenReturned(contact?: { environmentId: string; inContact: boolean }): void {
    let dropped: [string, WatchedServer][]
    if (contact) {
      if (!contact.inContact) {
        return
      }
      const server = this.servers.get(contact.environmentId)
      if (!server || this.watching(server)) {
        return
      }
      dropped = [[contact.environmentId, server]]
    } else {
      dropped = []
      for (const [key, server] of this.servers) {
        if (!this.watching(server)) {
          dropped.push([key, server])
        }
      }
      if (dropped.length === 0) {
        return
      }
    }
    void this.sources.describe().then(
      (described) => {
        for (const [key, server] of dropped) {
          const host = described.find((entry) => entry.environmentId === key)
          if (
            host?.health === 'available' &&
            this.servers.get(key) === server &&
            !this.watching(server)
          ) {
            this.open(server, host, true)
          }
        }
      },
      () => {}
    )
  }

  private open(server: WatchedServer, host: DescribedRelayHost, announceReady: boolean): void {
    this.closeWatch(server)
    server.host = host
    const open: OpenWatch = {
      watch: null,
      closed: false,
      ready: false,
      announceReady,
      quietSince: null
    }
    server.open = open
    const key = host.environmentId
    const changed = (): void => {
      if (!open.closed) {
        this.coalescer.schedule(key)
      }
    }
    const drop = (): void => {
      if (server.open === open) {
        this.closeWatch(server)
      }
    }
    void Promise.resolve(
      this.sources.watchChanges(host, host.identity, {
        // The opening ready alone is no change, or a flapping stream would loop read, open, ready.
        onChange: () => {
          if (open.ready || open.announceReady) {
            changed()
          }
          open.ready = true
          open.announceReady = false
          open.quietSince = performance.now()
        },
        onRowsChanged: () => {
          changed()
          if (open.ready) {
            open.quietSince = performance.now()
          }
        },
        onClose: drop
      })
    ).then((watch) => {
      if (open.closed) {
        watch.close()
      } else {
        open.watch = watch
      }
    }, drop)
  }

  private closeWatch(server: WatchedServer): void {
    const open = server.open
    server.open = null
    if (open) {
      open.closed = true
      open.watch?.close()
    }
  }

  private armUnacknowledgedRelease(key: string, server: WatchedServer): void {
    if (server.unackedReleaseTimer !== null) {
      return
    }
    const timer = setTimeout(() => {
      server.unackedReleaseTimer = null
      if (this.servers.get(key) === server) {
        this.stop(key, server)
      }
    }, UNACKNOWLEDGED_NOTICE_RELEASE_MS)
    timer.unref?.()
    server.unackedReleaseTimer = timer
  }

  private clearUnacknowledgedRelease(server: WatchedServer): void {
    if (server.unackedReleaseTimer !== null) {
      clearTimeout(server.unackedReleaseTimer)
      server.unackedReleaseTimer = null
    }
  }

  private stop(key: string, server: WatchedServer): void {
    this.clearUnacknowledgedRelease(server)
    server.notices.clear()
    this.closeWatch(server)
    this.servers.delete(key)
    this.coalescer.cancel(key)
    if (this.servers.size === 0) {
      this.stopStatusWatch?.()
      this.stopStatusWatch = null
    }
  }
}

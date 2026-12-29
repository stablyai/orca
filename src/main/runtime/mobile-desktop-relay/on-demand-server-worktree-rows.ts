import { lastVerifiedRuntimeStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isJsonStructureLimitError } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import {
  SERVER_FETCH_TIMEOUT_MS,
  fetchServerWorktreeRows,
  fetchServerWorktreeSnapshot,
  type FetchedServerWorktreeRows,
  type FetchedServerWorktreeSnapshot
} from './server-worktree-fetch'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type {
  RowsRefresh,
  ServerRowsMode,
  ServerWorktreeRows
} from './mobile-relay-host-rows-reads'
import { ServerReadsInParts, type ServerRowReader } from './server-reads-in-parts'
import {
  describeRelayHost,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'

const failedAt = new WeakMap<AbortSignal, number>()

type CachedServerWorktrees = FetchedServerWorktreeSnapshot & { fence: string; contact: AbortSignal }

// A phone's retryTooLarge reads a marked server at most once per this window, however often it is sent.
export const TOO_LARGE_RETRY_COOLDOWN_MS = 30_000

/** A server's pairing, runtime (a restart is a new one), protocol version and capabilities. */
function serverRowsEpoch(listing: MobileDesktopRelayListing, host: DescribedRelayHost): string {
  const status = lastVerifiedRuntimeStatus(listing.statusByEnvironmentId.get(host.environmentId))
  const capabilities = [...(status?.capabilities ?? [])].sort()
  return [relayHostFence(host.identity), status?.runtimeProtocolVersion, ...capabilities].join('\0')
}

/** The rows under this pairing fetched last, exact or coarse; exact on a tie. */
export function newerServerRows(
  serverRows: Pick<ServerWorktreeRows, 'cached' | 'separateModeSlots'>,
  environmentId: string,
  fence: string
): FetchedServerWorktreeRows | null {
  const exact = serverRows.cached(environmentId, fence)
  const coarse = serverRows.separateModeSlots && serverRows.cached(environmentId, fence, 'coarse')
  return coarse && (!exact || coarse.sentAt > exact.sentAt) ? coarse : exact
}

type SearchRead = { fence: string; sentAt: number | null }

/** Fetch only on phone requests; preserve last-known rows between them. */
export class OnDemandServerWorktreeRows implements ServerWorktreeRows {
  // Exact and coarse rows never share a slot, a join or a delta base.
  private readonly slots: Record<ServerRowsMode, Map<string, CachedServerWorktrees>> = {
    exact: new Map(),
    coarse: new Map()
  }
  // Identity-scoped fetches prevent re-pairing from joining old-server work.
  private readonly refreshing = new Map<string, Promise<RowsRefresh | undefined>>()
  private readonly latestRead = new Map<string, SearchRead>()
  // Why: such a server pays a full scan per read and still answers nothing, so a notice must not read it again.
  // Only a new epoch or a phone's retryTooLarge (its user opened the server's screen) reads it once more.
  private readonly tooLargeEpochs = new Map<string, string>()
  // When each server's last retry was admitted, oldest first; expired ones go at the next admission, not in sync.
  private readonly tooLargeRetriedAt = new Map<string, number>()
  // The reader fails every call on a link for one frame past its JSON structure limit, so that refusal marks a
  // server only when its next read in the same epoch gets it too.
  private readonly structureRefusals = new Map<string, string>()

  // A refused server is read again in a new epoch or on a phone's retry (tooLargeEpochs), not after a back-off.
  readonly reads = new ServerReadsInParts(0)
  readonly separateModeSlots = true

  constructor(private readonly hosts: MobileDesktopRelayHosts) {}

  // Disconnects retain rows; prune only removed servers when syncing.
  async sync(listing?: MobileDesktopRelayListing): Promise<void> {
    const resolved = listing ?? (await this.hosts.list())
    const configured = new Set(resolved.environments.map((environment) => environment.id))
    for (const cached of [
      ...Object.values(this.slots),
      this.latestRead,
      this.tooLargeEpochs,
      this.structureRefusals
    ]) {
      for (const environmentId of cached.keys()) {
        if (!configured.has(environmentId)) {
          cached.delete(environmentId)
        }
      }
    }
    this.reads.forgetAllBut(configured)
  }

  async refresh(
    environmentId: string,
    describedHost?: DescribedRelayHost,
    mode: ServerRowsMode = 'exact',
    retryTooLarge = false
  ): Promise<RowsRefresh | undefined> {
    const host = describedHost ?? describeRelayHost(await this.hosts.list(), environmentId)
    if (!host) {
      return undefined
    }
    const key = `${host.environmentId}\0${relayHostFence(host.identity)}\0${mode}`
    const inFlight = this.refreshing.get(key)
    if (inFlight) {
      return inFlight
    }
    const marked = this.tooLargeEpochs.has(host.environmentId)
    const retryAt = retryTooLarge && marked ? performance.now() : null
    if (
      retryAt !== null &&
      retryAt - (this.tooLargeRetriedAt.get(host.environmentId) ?? -Infinity) >=
        TOO_LARGE_RETRY_COOLDOWN_MS
    ) {
      for (const [retriedId, retriedAt] of this.tooLargeRetriedAt) {
        if (retryAt - retriedAt < TOO_LARGE_RETRY_COOLDOWN_MS) {
          break
        }
        this.tooLargeRetriedAt.delete(retriedId)
      }
      this.tooLargeRetriedAt.set(host.environmentId, retryAt)
    } else if (marked) {
      const listing = await this.hosts.list()
      const joined = this.refreshing.get(key)
      if (joined) {
        return joined
      }
      if (this.tooLarge(host.environmentId, listing)) {
        return undefined
      }
    }
    // A polling server has no change event. Only this read's publication can
    // confirm rows. A late reply after a disconnect updates a detached record.
    const attempt: SearchRead = { fence: relayHostFence(host.identity), sentAt: null }
    this.latestRead.set(host.environmentId, attempt)
    const refresh = this.fetchAsDesktop(host, mode, attempt).finally(() =>
      this.refreshing.delete(key)
    )
    this.refreshing.set(key, refresh)
    return refresh
  }

  searchRowsCurrent(environmentId: string, fence: string, sentAt: number): boolean {
    const read = this.latestRead.get(environmentId)
    return read?.fence === fence && sentAt === read.sentAt
  }

  invalidateSearchRows(environmentId: string): void {
    this.latestRead.delete(environmentId)
  }

  tooLarge(environmentId: string, listing: MobileDesktopRelayListing): boolean {
    const marked = this.tooLargeEpochs.get(environmentId)
    const host = marked === undefined ? undefined : describeRelayHost(listing, environmentId)
    if (!host || serverRowsEpoch(listing, host) !== marked) {
      this.tooLargeEpochs.delete(environmentId)
      return false
    }
    return true
  }

  cached(
    environmentId: string,
    fence: string,
    mode: ServerRowsMode = 'exact'
  ): FetchedServerWorktreeRows | null {
    const cached = this.slots[mode].get(environmentId)
    return cached?.fence === fence ? cached : null
  }

  rowsInContact(id: string, rows: FetchedServerWorktreeRows['rows'] | null): boolean {
    const exact = this.slots.exact.get(id)
    const cached = exact?.rows === rows ? exact : this.slots.coarse.get(id)
    return (
      cached?.rows === rows &&
      !cached.contact.aborted &&
      cached.sentAt > (failedAt.get(cached.contact) ?? -1)
    )
  }

  private async fetchAsDesktop(
    host: DescribedRelayHost,
    mode: ServerRowsMode,
    attempt: SearchRead
  ): Promise<RowsRefresh | undefined> {
    const slot = this.slots[mode]
    const fence = relayHostFence(host.identity)
    // The entry this read is sent against; a delta applies to its rows only.
    const held = slot.get(host.environmentId)
    // A too-large refusal applies to the epoch the read was sent under only.
    const epoch = serverRowsEpoch(await this.hosts.list(), host)
    let refusal: 'size' | 'structure' | undefined
    try {
      const contact = this.reads.contactSignal(host.environmentId)
      let sentAt = performance.now()
      const read = this.reads.forServer(
        host.environmentId,
        (method, params, options) =>
          this.hosts.call(host, method, params, {
            // Bound the transport too, so the next poll cannot join an indefinitely hung call.
            timeoutMs: SERVER_FETCH_TIMEOUT_MS,
            expected: host.identity,
            ...options,
            // A phone's row poll or a row notice, never a person's call: it must not wake an
            // idle-stopped WSL host, reset its status wake allowance, or count as its use.
            background: true
          }),
        SERVER_FETCH_TIMEOUT_MS
      )
      const call: ServerRowReader = (method, params, beforeSend) =>
        read(method, params, () => {
          sentAt = performance.now()
          beforeSend?.()
        }).then(
          // The server built its whole list and could not send it: over its reply size, or over
          // this reader's JSON limit.
          (response) => {
            if (!response.ok && response.error.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE) {
              refusal = 'size'
            }
            return response
          },
          (error: unknown) => {
            refusal ??= isJsonStructureLimitError(error) ? 'structure' : undefined
            throw error
          }
        )
      const fetched =
        mode === 'coarse'
          ? await fetchServerWorktreeSnapshot(
              host.environmentId,
              call,
              held?.fence === fence ? held : null
            )
          : await fetchServerWorktreeRows(host.environmentId, call)
      if (!fetched) {
        const withdrawThrough = () => {
          failedAt.set(contact, Math.max(sentAt, failedAt.get(contact) ?? -1))
          return sentAt
        }
        // A refusal from an epoch that has since changed says nothing about the server now.
        if (refusal && serverRowsEpoch(await this.hosts.list(), host) === epoch) {
          if (refusal === 'structure' && this.structureRefusals.get(host.environmentId) !== epoch) {
            this.structureRefusals.set(host.environmentId, epoch)
            return { published: false, withdrawThrough }
          }
          const published = this.tooLargeEpochs.get(host.environmentId) !== epoch
          this.tooLargeEpochs.set(host.environmentId, epoch)
          // Its rows from before it outgrew one reply can't update, so they are never listed or reused:
          // a retry always reads the server.
          for (const cached of Object.values(this.slots)) {
            cached.delete(host.environmentId)
          }
          return { published }
        }
        return { published: false, withdrawThrough }
      }
      const postListing = await this.hosts.list()
      const marked = this.tooLargeEpochs.get(host.environmentId)
      // A refusal in a newer epoch than this read was sent under stands over its rows.
      if (
        marked !== undefined &&
        marked !== epoch &&
        marked === serverRowsEpoch(postListing, host)
      ) {
        return { published: false, listing: postListing }
      }
      this.tooLargeEpochs.delete(host.environmentId)
      this.structureRefusals.delete(host.environmentId)
      // Removed servers must not repopulate rows with late replies.
      if (
        !postListing.environments.some(
          (entry) =>
            entry.id === host.environmentId &&
            relayHostFence(entry) === relayHostFence(host.identity)
        )
      ) {
        return { published: false, listing: postListing }
      }
      // A late reply never replaces an entry it was not sent against.
      // Only a reply becoming newest takes over the pending icon notice across slots.
      const newest = () => newerServerRows(this, host.environmentId, fence)?.rows ?? null
      const prior = newest()
      const published = slot.get(host.environmentId) === held
      if (published) {
        attempt.sentAt = fetched.sentAt
        // Capture identity before dispatch; transport checks cannot see later re-pairing.
        slot.set(host.environmentId, { fence, contact, ...fetched })
      }
      return { published, listing: postListing, snapshot: newest() === fetched.rows ? prior : null }
    } catch {
      return undefined
    }
  }
}

import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  CellPollReachability,
  type DeadCellVerdict,
  isNoBackendStatus
} from './cell-poll-reachability.js'
import { SeatFeedSchema } from './seat-feed-schema.js'
import { ShadowSeatDirectory } from './shadow-seat-directory.js'
import type { RelayConfig } from '../../config.js'
import {
  googleMetadataIdentityToken,
  reusedIdentityToken
} from '../../authentication/google-metadata-identity-token.js'

const SHADOW_SEAT_POLL_MS = 1_000
const SHADOW_SEAT_POLL_TIMEOUT_MS = 2_000
const SHADOW_SEAT_CELL_LIST_REFRESH_MS = 30_000
// Google identity tokens live an hour; one per poll would be 26 metadata reads a second.
const IDENTITY_TOKEN_REUSE_MS = 10 * 60_000
const SUMMARY_INTERVAL_MS = 60_000
const WITHHELD_LOG_INTERVAL_MS = 60_000
const CELL_LIST_RETRY_BASE_MS = 1_000
const CELL_LIST_RETRY_MAX_MS = SHADOW_SEAT_CELL_LIST_REFRESH_MS
// A drain backlog drains over a few polls rather than holding one slot indefinitely.
const MAX_PAGES_PER_POLL = 5

export type SeatFeedCell = {
  cellId: string
  cellUrl: string
  region: RelayRegion
  // When placement's liveness rule stops calling this cell live; null when not ready.
  heartbeatExpiresAt: number | null
  // Live, with capacity, and not roll-isolated: completeness waits only on these.
  requiredForComplete: boolean
  // relay_cell_runtime's: a new one means the process that reported its switches is gone.
  incarnation?: string
  // Admission state general and not roll-isolated: reserve placement uses only these.
  general?: boolean
  // Zero for a row that can hold no host; absent from callers that do not read it.
  capacityRequests?: number
}

type ShadowSeatPollerOptions = {
  listCells: () => Promise<SeatFeedCell[]>
  fetch?: typeof fetch
  identityToken?: (audience: string) => Promise<string>
  now?: () => number
  pollMs?: number
  log?: (line: string) => void
  // True while this director places on reserve cells (ORCA_RELAY_RESERVE_PLACEMENT=on).
  reserver?: () => boolean
}

export type ShadowSeatPoller = {
  directory: ShadowSeatDirectory
  // The cell list as last read: url, region, liveness and admission.
  cells: () => readonly SeatFeedCell[]
  // When the poller started, for the startup gate.
  startedAt: number
  // One round: refreshes the cell list when due, then polls every idle cell.
  tick: () => Promise<void>
  // This director's polls to the cell have gone unanswered long enough to count as death evidence;
  // null while they are answered.
  deadCellVerdict: (cellId: string, now: number) => DeadCellVerdict | null
  stop: () => void
}

// Null unless this is a director with the rehome credential and at least one cell switched on.
export function startShadowSeatPoller(
  config: Pick<RelayConfig, 'role' | 'rehomeAudience' | 'shadowSeatFeedCells'>,
  options: ShadowSeatPollerOptions
): ShadowSeatPoller | null {
  const selection = config.shadowSeatFeedCells
  if (
    config.role !== 'director' ||
    !config.rehomeAudience ||
    selection === undefined ||
    (selection !== 'all' && selection.length === 0)
  ) {
    return null
  }
  const audience = config.rehomeAudience
  const fetchImpl = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.warn(line))
  const tokenProvider =
    options.identityToken ??
    ((tokenAudience: string) => googleMetadataIdentityToken(tokenAudience, fetchImpl))
  const directory = new ShadowSeatDirectory()
  const reachability = new CellPollReachability()
  const startedAt = now()
  const inFlight = new Set<string>()
  let lastSummaryAt = now()
  let stopped = false

  const identity = reusedIdentityToken(() => tokenProvider(audience), now, IDENTITY_TOKEN_REUSE_MS)
  const cellList = createCellList(
    selection,
    () => options.listCells(),
    now,
    log,
    (cells, readAt) => {
      directory.setCells(
        cells.map((cell) => cell.cellId),
        cells.filter((cell) => cell.requiredForComplete).map((cell) => cell.cellId),
        {
          readAt,
          expiresAt: new Map(
            cells.flatMap((cell) =>
              cell.heartbeatExpiresAt === null ? [] : [[cell.cellId, cell.heartbeatExpiresAt]]
            )
          )
        }
      )
      reachability.forget(new Set(cells.map((cell) => cell.cellId)))
    }
  )

  // Returns true when the cell cut the page and the next one should follow at once.
  const fetchPage = async (cell: SeatFeedCell): Promise<boolean> => {
    const url = new URL('/v1/admin/cell-seats', cell.cellUrl)
    const polledAt = now()
    const since = directory.since(cell.cellId)
    if (since !== undefined) {
      url.searchParams.set('since', since)
    }
    // Placing on reserve cells: keeps each cell's dead-man from flipping it back to db.
    if (options.reserver?.()) {
      url.searchParams.set('reserver', '1')
    }
    // Outside the request: a token this director cannot mint says nothing about the cell.
    const token = await identity()
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SHADOW_SEAT_POLL_TIMEOUT_MS)
    }).catch((error: unknown) => {
      reachability.unanswered(cell.cellId, now())
      throw error
    })
    if (stopped) {
      return false
    }
    if (isNoBackendStatus(response.status)) {
      reachability.unanswered(cell.cellId, now())
    } else {
      reachability.answered(cell.cellId)
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined)
      directory.markNoFeed(cell.cellId, now(), cell.incarnation)
      return false
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      directory.fail(cell.cellId, `status_${response.status}`)
      return false
    }
    const body = SeatFeedSchema.safeParse(await response.json().catch(() => null))
    if (!body.success) {
      directory.fail(cell.cellId, 'malformed')
      return false
    }
    directory.apply(cell.cellId, body.data, now(), polledAt)
    return body.data.more === true && directory.cellState(cell.cellId)?.status === 'live'
  }

  const poll = async (cell: SeatFeedCell): Promise<void> => {
    if (inFlight.has(cell.cellId)) {
      return
    }
    inFlight.add(cell.cellId)
    try {
      let page = 1
      while ((await fetchPage(cell)) && page < MAX_PAGES_PER_POLL) {
        page += 1
      }
    } catch (error) {
      directory.fail(
        cell.cellId,
        error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable'
      )
    } finally {
      inFlight.delete(cell.cellId)
    }
  }

  const round = async (awaitPolls: boolean): Promise<void> => {
    if (stopped) {
      return
    }
    const refresh = cellList.refresh()
    // Await only the first cell list; later slow refreshes must not skip a poll round.
    if (!cellList.hasBeenRead()) {
      await refresh
    }
    // A slow cell holds only its own slot; the timer never waits on it.
    const polls = cellList.cells().map((cell) => poll(cell))
    if (awaitPolls) {
      await Promise.all([refresh, ...polls])
    }
    if (now() - lastSummaryAt >= SUMMARY_INTERVAL_MS) {
      lastSummaryAt = now()
      log(JSON.stringify({ event: 'orca_relay_shadow_seat_summary', ...directory.summary(now()) }))
    }
  }

  const timer = setInterval(() => {
    round(false).catch((error: unknown) => {
      log(
        JSON.stringify({
          event: 'orca_relay_shadow_seat_round_failed',
          reason: error instanceof Error ? error.message : 'unknown'
        })
      )
    })
  }, options.pollMs ?? SHADOW_SEAT_POLL_MS)
  timer.unref()
  return {
    directory,
    cells: cellList.cells,
    startedAt,
    tick: () => round(true),
    deadCellVerdict: createDeadCellVerdicts(directory, reachability, cellList.cells, log),
    stop: () => {
      stopped = true
      clearInterval(timer)
    }
  }
}

// The cells to poll, read again every half minute; a failed read keeps the last list.
function createCellList(
  selection: 'all' | readonly string[],
  listCells: () => Promise<SeatFeedCell[]>,
  now: () => number,
  log: (line: string) => void,
  onListed: (cells: readonly SeatFeedCell[], readAt: number) => void
) {
  let cells: SeatFeedCell[] = []
  let lastReadAt: number | undefined
  let inFlight = false
  let failures = 0
  let retryAt = 0

  const refresh = async (): Promise<void> => {
    if (inFlight) {
      return
    }
    if (lastReadAt !== undefined && now() - lastReadAt < SHADOW_SEAT_CELL_LIST_REFRESH_MS) {
      return
    }
    if (now() < retryAt) {
      return
    }
    inFlight = true
    try {
      const readAt = now()
      const listed = await listCells()
      cells =
        selection === 'all' ? listed : listed.filter((cell) => selection.includes(cell.cellId))
      onListed(cells, readAt)
      lastReadAt = now()
      failures = 0
    } catch (error) {
      // Keep polling last list through DB outages; back off refreshes to protect the three-connection pool.
      failures += 1
      const backoffMs = CELL_LIST_RETRY_BASE_MS * 2 ** (failures - 1)
      retryAt = now() + Math.min(CELL_LIST_RETRY_MAX_MS, backoffMs)
      log(
        JSON.stringify({
          event: 'orca_relay_shadow_seat_cell_list_failed',
          failures,
          reason: error instanceof Error ? error.message : 'unknown'
        })
      )
    } finally {
      inFlight = false
    }
  }

  return {
    cells: (): readonly SeatFeedCell[] => cells,
    hasBeenRead: () => lastReadAt !== undefined,
    refresh
  }
}

function createDeadCellVerdicts(
  directory: ShadowSeatDirectory,
  reachability: CellPollReachability,
  cells: () => readonly SeatFeedCell[],
  log: (line: string) => void
): ShadowSeatPoller['deadCellVerdict'] {
  const withheldLoggedAt = new Map<string, number>()
  return (cellId, at) => {
    // Count peers with feed evidence, plus the candidate: PostgreSQL reserve implies a feed image, even if director restarted after it died.
    const feedCells = cells().filter((cell) => {
      if ((cell.capacityRequests ?? 1) <= 0) {
        return false
      }
      if (cell.cellId === cellId) {
        return true
      }
      const state = directory.cellState(cell.cellId)
      return state?.status !== 'no-feed' && state?.lastLiveAt !== undefined
    })
    const verdict = reachability.verdict(cellId, feedCells, at)
    // A withheld verdict strands that cell's hosts until an operator fences it, so it alerts.
    if (
      verdict?.withheld &&
      at - (withheldLoggedAt.get(cellId) ?? -Infinity) >= WITHHELD_LOG_INTERVAL_MS
    ) {
      withheldLoggedAt.set(cellId, at)
      log(JSON.stringify({ event: 'orca_relay_dead_cell_verdict_withheld', cellId, ...verdict }))
    }
    return verdict
  }
}

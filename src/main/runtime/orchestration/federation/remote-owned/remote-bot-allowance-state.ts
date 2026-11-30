import type { OrchestrationDb } from '../../db/orchestration-db'

type InFlightAllowance = {
  limit: number | null
  revision: number
}

type PeerBotAllowanceState = {
  known: boolean
  confirmedLimit: number | null
  confirmedRevision: number
  reportedOccupiedSlots: number | null
  reportedOccupiedRevision: number
  inFlight: Map<symbol, InFlightAllowance>
  /** Failed sends whose peer outcome is unknown; cleared once a higher revision confirms. */
  ambiguous: InFlightAllowance[]
}

const peerAllowancesByDb = new WeakMap<OrchestrationDb, Map<string, PeerBotAllowanceState>>()
const pendingLocalSlotsByDb = new WeakMap<OrchestrationDb, Map<string, number>>()

function peerAllowanceKey(environmentId: string, botId: string): string {
  return `${environmentId}\n${botId}`
}

function getOrCreatePeerAllowanceMap(db: OrchestrationDb): Map<string, PeerBotAllowanceState> {
  let map = peerAllowancesByDb.get(db)
  if (!map) {
    map = new Map()
    peerAllowancesByDb.set(db, map)
  }
  return map
}

function getOrCreatePeerAllowanceState(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): PeerBotAllowanceState {
  const map = getOrCreatePeerAllowanceMap(db)
  const key = peerAllowanceKey(environmentId, botId)
  let state = map.get(key)
  if (!state) {
    state = {
      known: false,
      confirmedLimit: null,
      confirmedRevision: 0,
      reportedOccupiedSlots: null,
      reportedOccupiedRevision: 0,
      inFlight: new Map(),
      ambiguous: []
    }
    map.set(key, state)
  }
  return state
}

/**
 * Allocates a durable strictly increasing revision for Bot allowance updates in SQLite so
 * revisions stay monotonic across process restarts and backward wall-clock jumps.
 */
export function nextRemoteBotAllowanceRevision(db: OrchestrationDb, botId: string): number {
  const candidate = Math.max(1, Date.now())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING last_revision returns a single integer column.
  const row = db.db
    .prepare(
      `INSERT INTO remote_bot_allowance_revisions (bot_id, last_revision)
       VALUES (?, ?)
       ON CONFLICT(bot_id) DO UPDATE SET
         last_revision = CASE
           WHEN excluded.last_revision > remote_bot_allowance_revisions.last_revision
             THEN excluded.last_revision
           ELSE remote_bot_allowance_revisions.last_revision + 1
         END
       RETURNING last_revision`
    )
    .get(botId, candidate) as { last_revision: number }
  return row.last_revision
}

export function beginRemoteBotAllowanceSend(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  limit: number | null,
  revision = 0
): symbol {
  const state = getOrCreatePeerAllowanceState(db, environmentId, botId)
  const token = Symbol('bot-allowance-attempt')
  state.inFlight.set(token, { limit, revision })
  return token
}

export function finishRemoteBotAllowanceSend(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  token: symbol,
  outcome: 'confirmed' | 'rejected' | 'ambiguous',
  revision?: number
): void {
  const state = getOrCreatePeerAllowanceState(db, environmentId, botId)
  const attempt = state.inFlight.get(token)
  state.inFlight.delete(token)
  if (outcome === 'confirmed') {
    const nextRevision = revision ?? attempt?.revision ?? state.confirmedRevision
    if (!state.known || nextRevision >= state.confirmedRevision) {
      state.known = true
      state.confirmedLimit = attempt?.limit ?? null
      state.confirmedRevision = nextRevision
      state.ambiguous = state.ambiguous.filter((entry) => entry.revision > nextRevision)
    }
    return
  }
  if (outcome === 'ambiguous' && attempt) {
    // Delivery outcome is uncertain (e.g. timeout/disconnect or remote error after header
    // admission): keep this allowance conservatively active until a higher revision confirms.
    const nextRevision = revision ?? attempt.revision
    if (!state.known || nextRevision > state.confirmedRevision) {
      state.ambiguous.push({ limit: attempt.limit, revision: nextRevision })
    }
  }
}

/**
 * Records the live occupied Bot worker slot count reported by a paired server after applying an
 * allowance update at `revision`, so Home does not reclaim slots still running on the peer.
 */
export function recordPeerReportedBotOccupiedSlots(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  occupiedSlots: number | null,
  revision = 0
): void {
  const state = getOrCreatePeerAllowanceState(db, environmentId, botId)
  if (revision < state.reportedOccupiedRevision) {
    return
  }
  state.reportedOccupiedSlots = occupiedSlots
  state.reportedOccupiedRevision = revision
}

/**
 * Returns the conservative upper bound on the allowance a paired server may currently hold,
 * accounting for confirmed state, in-flight sends, ambiguous timed-out sends, and the peer's
 * last reported live occupied slot count.
 */
export function effectiveGrantedRemoteBotAllowance(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): { known: boolean; limit: number | null; reportedOccupiedSlots: number | null } {
  const state = peerAllowancesByDb.get(db)?.get(peerAllowanceKey(environmentId, botId))
  if (!state) {
    return { known: false, limit: null, reportedOccupiedSlots: null }
  }
  const hasUncertain = state.inFlight.size > 0 || state.ambiguous.length > 0
  if (!state.known && !hasUncertain) {
    return { known: false, limit: null, reportedOccupiedSlots: state.reportedOccupiedSlots }
  }
  let maxLimit: number | null = state.known ? state.confirmedLimit : 0
  const fold = (candidate: number | null): void => {
    if (maxLimit === null || candidate === null) {
      maxLimit = null
      return
    }
    if (candidate > maxLimit) {
      maxLimit = candidate
    }
  }
  for (const entry of state.inFlight.values()) {
    fold(entry.limit)
  }
  for (const entry of state.ambiguous) {
    fold(entry.limit)
  }
  return {
    known: state.known,
    limit: maxLimit,
    reportedOccupiedSlots: state.reportedOccupiedSlots
  }
}

export function shouldSyncRemoteBotAllowance(
  db: OrchestrationDb,
  environmentId: string,
  botId: string,
  desiredLimit: number | null,
  force = false
): boolean {
  if (force) {
    return true
  }
  const state = peerAllowancesByDb.get(db)?.get(peerAllowanceKey(environmentId, botId))
  if (!state || !state.known) {
    return true
  }
  if (state.inFlight.size > 0 || state.ambiguous.length > 0) {
    return true
  }
  if (
    state.reportedOccupiedSlots !== null &&
    desiredLimit !== null &&
    state.reportedOccupiedSlots > desiredLimit
  ) {
    return true
  }
  return state.confirmedLimit !== desiredLimit
}

/**
 * Reserves `count` in-process pending local worker slots for `botId` while a local start shrinks
 * peer allowances and prepares its SQLite dispatch insert, so concurrent starts and allowance
 * syncs cannot restore excess peer allowance before the local start commits.
 */
export function acquirePendingLocalBotSlot(
  db: OrchestrationDb,
  botId: string,
  count = 1
): () => void {
  if (count <= 0) {
    return () => undefined
  }
  let map = pendingLocalSlotsByDb.get(db)
  if (!map) {
    map = new Map()
    pendingLocalSlotsByDb.set(db, map)
  }
  map.set(botId, (map.get(botId) ?? 0) + count)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const current = map?.get(botId) ?? 0
    const next = current - count
    if (next <= 0) {
      map?.delete(botId)
    } else {
      map?.set(botId, next)
    }
  }
}

export function getPendingLocalBotSlots(db: OrchestrationDb, botId: string): number {
  return pendingLocalSlotsByDb.get(db)?.get(botId) ?? 0
}

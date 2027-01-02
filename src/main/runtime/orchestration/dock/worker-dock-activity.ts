import type { TerminalRecordsPart } from '../../terminal/records/terminal-records-part'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { PaneAgentsPart } from '../../agent-session/status/pane-agents-part'
import type { ObservedAgentStatusPaneIdentity } from '../../../agent-hooks/observations/agent-status-ipc-boundary'
import type { OrchestrationDb } from '../db/orchestration-db'
import { workerDockSession } from './worker-dock-source'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  isAgentStatusFresh
} from '#shared/agent-status/contracts/agent-status-freshness'
import {
  createSessionWorkerLivenessReader,
  structuredWorkerSessionIdOf
} from '../workers/lifecycle/session-worker-liveness'
import { chatAssigneeSessionId } from '../workers/lifecycle/chat-assignee'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { mintFleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { FleetSessionObservation } from '#shared/orchestration/fleet/orchestration-fleet-projection'
import type { WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '#shared/agent-status/lifecycle/agent-background-wait'
import { sessionWorkerActivityBadge } from '#shared/orchestration/workers/worker-activity-badge'

export type WorkerDockActivity = {
  episode: string
  state: WorkerDockEntry['state']
  changedAt: number
  /** A fresh status's turn start, or its state's start when the agent reports no turn. */
  startedAt?: number
  /** The pane a fresh status was read from. */
  paneKey?: string
  /** When an idle worker with no fresh status went idle; it ages out of the dock from then. */
  idleSince?: number
}
type WorkerDockActivityStore = {
  revision: number
  bySource: Map<string, Map<string, WorkerDockActivity>>
  /** Other chats' candidate workers by reading chat, then owning chat: each chat whose Other chats
   *  rows count them keeps its own, so two chats reading the same owner never evict each other. */
  elsewhere: Map<string, Map<string, Map<string, WorkerDockActivity>>>
}

// Agent status already lives in memory, so the running/idle look it derives does too: no DB write per status change.
const stores = new WeakMap<OrchestrationDb, WorkerDockActivityStore>()

export function activityStore(db: OrchestrationDb): WorkerDockActivityStore {
  let store = stores.get(db)
  if (!store) {
    store = { revision: 0, bySource: new Map(), elsewhere: new Map() }
    stores.set(db, store)
  }
  return store
}

/** The source's ready workers' activity by dispatch, as last derived from agent status. */
export function readWorkerDockActivity(
  db: OrchestrationDb,
  source: string
): ReadonlyMap<string, WorkerDockActivity> | undefined {
  return stores.get(db)?.bySource.get(source)
}

/** Rises with every activity change; added to the snapshot revision so readers see it move. */
export function workerDockActivityRevision(db: OrchestrationDb): number {
  return stores.get(db)?.revision ?? 0
}

export type ActivityRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalProcessIncarnation'>
    host: Pick<RuntimeHostPart, 'readObservedAgentStatusPaneIdentityFn'>
    agents: Pick<
      PaneAgentsPart,
      'readAgentStatusOfPanes' | 'getAgentStatusTerminalHandleForPaneKey'
    >
  }
}

function statusConfirmed(status: AgentStatusIpcPayload): boolean {
  return !status.restoredUnconfirmed && !status.providerSessionOnly
}

/** Silence can't undo an ended turn: only a new turn's status does. */
function turnEnded(status: AgentStatusIpcPayload): boolean {
  return (
    statusConfirmed(status) && (status.state === 'done' || agentBackgroundWait(status) !== null)
  )
}

function statusFresh(status: AgentStatusIpcPayload, now: number): boolean {
  return (
    statusConfirmed(status) &&
    isAgentStatusFresh(
      {
        ...status,
        updatedAt: status.receivedAt,
        structuredHostOwned: status.structuredHost === 'owned' ? true : undefined
      },
      now
    )
  )
}

export function paneStatuses(runtime: ActivityRuntime, pane: string): AgentStatusIpcPayload[] {
  return runtime.parts.agents.readAgentStatusOfPanes([pane]).filter((row) => row.paneKey === pane)
}

/** Antigravity restamps its turn at every model call, so its row keeps the dispatch's start. */
function statusStartedAt(status: AgentStatusIpcPayload): number | undefined {
  return status.agentType === 'antigravity'
    ? undefined
    : (status.turnStartedAt ?? status.stateStartedAt)
}

/** What one pane's status adds to the dock's look; a heartbeat leaves it the same. */
export function paneSignature(rows: readonly AgentStatusIpcPayload[], now: number): string {
  return JSON.stringify(
    rows.map((row) => [
      row.state,
      row.stateStartedAt,
      statusStartedAt(row),
      row.structuredHost,
      statusFresh(row, now),
      Boolean(agentBackgroundWait(row))
    ])
  )
}

/** One dock subscription's activity: it wakes only when a ready worker's pane changes what the dock
 *  shows, so heartbeats and prompt edits cost one pane read, never a SELECT or an every-pane snapshot. */
export function workerDockActivitySource(
  db: OrchestrationDb,
  party: string,
  runtime: ActivityRuntime & {
    parts: { host: Pick<RuntimeHostPart, 'subscribeAgentStatusRowChanges'> }
  }
): { refresh: () => number | null; subscribe: (wake: () => void) => () => void } {
  const panes = new Set<string>()
  const seen = new Map<string, string>()
  const signature = (pane: string) => paneSignature(paneStatuses(runtime, pane), Date.now())
  return {
    refresh: () => {
      const expiresAt = refreshWorkerDockActivity(db, party, runtime, panes)
      for (const pane of seen.keys()) {
        if (!panes.has(pane)) {
          seen.delete(pane)
        }
      }
      for (const pane of panes) {
        seen.set(pane, signature(pane))
      }
      return expiresAt
    },
    subscribe: (wake) =>
      runtime.parts.host.subscribeAgentStatusRowChanges((pane) => {
        if (!panes.has(pane)) {
          return
        }
        const next = signature(pane)
        if (seen.get(pane) === next) {
          return
        }
        seen.set(pane, next)
        wake()
      })
  }
}

/** A ready worker's dispatch row: id, assignee_pane_key, assignee_handle, process_incarnation. */
type ActivityCandidate = Readonly<Record<string, unknown>>

/** Whether a terminal worker's own process still runs in the pane its status came from. */
function runsInObservedPane(
  runtime: ActivityRuntime,
  row: ActivityCandidate,
  pane: string,
  observed: ObservedAgentStatusPaneIdentity | null
): boolean {
  return (
    observed?.kind === 'observed' &&
    observed.dispatchId === String(row.id) &&
    observed.terminalHandle === row.assignee_handle &&
    runtime.parts.agents.getAgentStatusTerminalHandleForPaneKey(pane) === observed.terminalHandle &&
    runtime.parts.records.getTerminalProcessIncarnation(observed.terminalHandle) ===
      observed.processIncarnation &&
    (!row.process_incarnation || row.process_incarnation === observed.processIncarnation)
  )
}

/** The last moment this status counts as fresh; null when nothing needs to check it then. */
function lastFreshAt(status: AgentStatusIpcPayload, now: number): number | null {
  if (status.structuredHost === 'owned') {
    return null
  }
  const deadline = (status.evidenceObservedAt ?? status.receivedAt) + AGENT_STATUS_STALE_AFTER_MS
  // Fresh at its deadline too: the caller checks just after it.
  return deadline >= now ? deadline : null
}

function stateFromStatus(
  db: OrchestrationDb,
  id: string,
  status: AgentStatusIpcPayload
): WorkerDockEntry['state'] {
  const badge = sessionWorkerActivityBadge({
    state: 'working',
    activity: status.state,
    backgroundWait: agentBackgroundWait(status) ?? undefined
  })
  if (badge) {
    return badge === 'working' ? 'running' : badge
  }
  // Clients label both alike; only `waiting` means it asked its coordinator something.
  return db.questions.listPendingQuestionIdsForDispatch(id).length ? 'waiting' : 'coordinator'
}

/** What a fresh status shows, dated by the clocks the host keeps with it. */
function activityFromStatus(
  status: AgentStatusIpcPayload,
  incarnation: unknown,
  state: WorkerDockEntry['state'],
  pane: string,
  kept: WorkerDockActivity | undefined,
  now: number
): WorkerDockActivity {
  const wait = agentBackgroundWait(status)
  const since = wait?.since ?? status.stateStartedAt
  const episode = JSON.stringify([incarnation, since, state])
  // A relayed agent dates its wait on its own computer's clock.
  const datedHere = !wait || status.connectionId === null
  const startedAt = statusStartedAt(status)
  // One dated no later than the look it replaces began when it was seen.
  const usable = datedHere && since <= now && (!kept || since > kept.changedAt)
  return {
    episode,
    state,
    changedAt: kept?.episode === episode ? kept.changedAt : usable ? since : now,
    ...(startedAt === undefined ? {} : { startedAt: Math.min(startedAt, now) }),
    paneKey: pane
  }
}

/** What shows without a fresh status: whether the host proved the worker's session exited, and how. */
function activityWithoutFreshStatus(
  session: FleetSessionObservation | undefined,
  kept: WorkerDockActivity | undefined,
  now: number
): WorkerDockActivity {
  // A session the host proved exited (e.g. Orca quit mid-turn) stopped; it is not unavailable.
  const exited = session?.status === 'exited' ? session : null
  const evictedIdle = exited?.evictedIdle === true
  const state = !exited ? 'unavailable' : evictedIdle ? 'idle' : 'unexpected'
  const idleSince = evictedIdle ? exited.exitedAt : undefined
  return {
    episode: state,
    state,
    changedAt: kept?.episode === state ? kept.changedAt : now,
    ...(idleSince === undefined ? {} : { idleSince })
  }
}

/** The episode names the state too, and `changedAt` follows from it. */
function showsTheSame(kept: WorkerDockActivity, latest: WorkerDockActivity): boolean {
  return (
    kept.episode === latest.episode &&
    kept.paneKey === latest.paneKey &&
    kept.startedAt === latest.startedAt &&
    kept.idleSince === latest.idleSince
  )
}

/** One pass over some ready workers: each worker's look from its pane's status, the earliest time a
 *  fresh status goes stale, and the panes worth watching. Reads pane statuses; a ready worker whose
 *  assignee is a chat may also read that chat's durable worker session rows (indexed lookups). */
export function deriveActivity(
  db: OrchestrationDb,
  runtime: ActivityRuntime,
  candidates: readonly ActivityCandidate[],
  previous: ReadonlyMap<string, WorkerDockActivity> | undefined,
  panes: Set<string> | undefined,
  now: number
): { next: Map<string, WorkerDockActivity>; changed: boolean; expiresAt: number | null } {
  let expiresAt: number | null = null
  // Only the panes these workers run in are read, never every pane's status.
  const byPane = new Map<string, AgentStatusIpcPayload | undefined>()
  const statusOf = (pane: string) => {
    if (!byPane.has(pane)) {
      byPane.set(pane, paneStatuses(runtime, pane).at(-1))
    }
    return byPane.get(pane)
  }
  const sessionFor = createSessionWorkerLivenessReader(db, (pane) => {
    // A structured worker's status lives at its session's derived pane, not its minted assignee pane.
    panes?.add(pane)
    const status = statusOf(pane)
    return status
      ? mintFleetAgentStatusEvidence(status, { kind: 'unresolved', reason: 'pane_not_bound' })
      : undefined
  })
  // Only the given ready workers are kept, so a settled or deleted worker's entry goes with it.
  const next = new Map<string, WorkerDockActivity>()
  let changed = previous !== undefined && previous.size !== candidates.length
  for (const row of candidates) {
    const id = String(row.id)
    const subject = {
      agentTerminalHandle: typeof row.assignee_handle === 'string' ? row.assignee_handle : null,
      resource: {
        processIncarnation:
          typeof row.process_incarnation === 'string' ? row.process_incarnation : null
      }
    }
    const session = sessionFor(subject)
    // Watch a known session's pane even while unverifiable, so its coming up wakes the dock.
    // No db: sessionFor already loaded any durable identity into memory, so this adds no SQL.
    const known =
      chatAssigneeSessionId(subject.agentTerminalHandle) ??
      structuredWorkerSessionIdOf(subject, null)
    if (known) {
      panes?.add(chatPaneKey(known))
    }
    const pane =
      session?.status === 'live' && session.activity
        ? session.activity.activity.paneKey
        : typeof row.assignee_pane_key === 'string'
          ? row.assignee_pane_key
          : null
    const observed = pane ? runtime.parts.host.readObservedAgentStatusPaneIdentityFn(pane) : null
    const status = pane ? statusOf(pane) : undefined
    const bound = pane !== null && runsInObservedPane(runtime, row, pane, observed)
    const running = session ? session.status === 'live' : bound
    const kept = previous?.get(id)
    let latest: WorkerDockActivity
    const fresh = status !== undefined && statusFresh(status, now)
    if (pane && running && status && (fresh || turnEnded(status))) {
      const deadline = lastFreshAt(status, now)
      if (deadline !== null) {
        expiresAt = Math.min(expiresAt ?? deadline, deadline)
      }
      const state = stateFromStatus(db, id, status)
      latest = activityFromStatus(status, row.process_incarnation, state, pane, kept, now)
      if (!fresh) {
        latest.idleSince = latest.changedAt
      }
    } else {
      latest = activityWithoutFreshStatus(session, kept, now)
    }
    if (kept && showsTheSame(kept, latest)) {
      next.set(id, kept)
    } else {
      next.set(id, latest)
      changed = true
    }
  }
  return { next, changed, expiresAt }
}

export function collectAssigneePanes(
  candidates: readonly ActivityCandidate[],
  panes?: Set<string>
) {
  panes?.clear()
  for (const row of candidates) {
    if (typeof row.assignee_pane_key === 'string') {
      panes?.add(row.assignee_pane_key)
    }
  }
}

/** The host normalizes each represented status episode once; replay and heartbeats keep its time. */
export function refreshWorkerDockActivity(
  db: OrchestrationDb,
  party: string,
  runtime: ActivityRuntime,
  panes?: Set<string>
): number | null {
  const source = workerDockSession(party)
  const candidates = db.db
    .prepare(
      `SELECT d.id, d.assignee_pane_key, d.assignee_handle, d.process_incarnation
    FROM worker_dock_facts f INDEXED BY worker_dock_source_state
    JOIN dispatch_contexts d ON d.id = f.dispatch_id WHERE f.source = ? AND f.state = 'ready'`
    )
    .all(source)
  collectAssigneePanes(candidates, panes)
  if (!candidates.length) {
    stores.get(db)?.bySource.delete(source)
    return null
  }
  const store = activityStore(db)
  const { next, changed, expiresAt } = deriveActivity(
    db,
    runtime,
    candidates,
    store.bySource.get(source),
    panes,
    Date.now()
  )
  store.bySource.set(source, next)
  if (changed) {
    store.revision += 1
    db.workerDockSources.invalidate(source, false)
  }
  return expiresAt
}

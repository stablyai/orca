import { exposeUtcTimestamp } from '../utc-timestamp'
import {
  MAX_TRACE_TIME_MS,
  ORCHESTRATION_TRACE_DISPATCH_LIMIT
} from '#shared/orchestration/orchestration-run-pagination'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../dispatch-context/dispatch-circuit-breaker'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { potentiallyLiveRemoteAttachmentSql } from '../federation/remote-attachment-liveness'
import { isRemoteDispatchTerminal } from '../remote-owned/remote-dispatch-status'

export function recordedMs(value: unknown): number | null {
  const utc = typeof value === 'string' ? exposeUtcTimestamp(value) : null
  if (!utc || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(utc)) {
    return null
  }
  const iso = utc.length === 20 ? `${utc.slice(0, -1)}.000Z` : utc
  const time = Date.parse(iso)
  return time > 0 && time <= MAX_TRACE_TIME_MS && new Date(time).toISOString() === iso ? time : null
}

export function upper(ms: number | null, value: unknown) {
  return ms === null ? Infinity : ms + (String(value).includes('.') ? 0 : 999)
}

// SSH records local claims too. Only unresolved or conflicting scopes make the history uncertain.
export function hostCoverage(
  dispatch: unknown,
  resource: unknown,
  handle: unknown,
  custody: unknown
) {
  if (custody !== null && (typeof custody !== 'string' || !custody)) {
    return 2
  }
  const structured =
    (typeof handle === 'string' && isStructuredWorkerHandle(handle)) ||
    isStructuredWorkerHandle(custody)
  let local: string | undefined
  let ssh: string | undefined
  for (const raw of [dispatch, resource]) {
    if (raw !== null && typeof raw !== 'string') {
      return 2
    }
    const scope = readWorkerTerminalHostScope(raw)
    if (scope.kind === 'absent') {
      continue
    }
    if (structured && !(scope.kind === 'local' && scope.scope?.kind === 'local')) {
      return 2
    }
    if (scope.kind === 'local') {
      if (!scope.scope && !raw?.startsWith('local:')) {
        return 2
      }
      const key = scope.scope?.kind === 'wsl' ? `wsl:${scope.scope.distro}` : `local:${scope.id}`
      if (local && local !== key) {
        return 2
      }
      local = key
    } else if (
      scope.kind === 'remote' &&
      scope.scope?.kind === 'ssh' &&
      (!ssh || ssh === scope.id)
    ) {
      ssh = scope.id
    } else {
      return 2
    }
  }
  return ssh ? (local ? 2 : 1) : 0
}

export function activeWorker(state: unknown) {
  return ['starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown'].some((s) => state === s)
}

export function terminal(status: unknown, worker: unknown) {
  return Number(
    typeof status === 'string' &&
      (worker === null || typeof worker === 'string') &&
      isRemoteDispatchTerminal({ status, worker_state: worker })
  )
}

// Empty text cannot pass any projected enum, ID or timestamp check.
const bounded = (field: string, bytes = 32) =>
  `CASE WHEN octet_length(${field}) > ${bytes} THEN '' ELSE ${field} END`

// Native JSON uses 16 bytes per Dispatch ID plus quotes and a comma.
const ownerBytes = 1 + 19 * ORCHESTRATION_TRACE_DISPATCH_LIMIT

const sameParty = (claim: 'p' | 'd', assignee: 'p' | 'd' = 'p') => `orca_trace_party(
  ${bounded(`${claim}.creator_handle`, 256)},${bounded(`${claim}.creator_pane_key`, 256)},
  ${bounded(`${assignee}.assignee_handle`, 256)},${bounded(`${assignee}.assignee_pane_key`, 256)})`

const overlaps = (end: string, start: string, strict = false) =>
  `orca_trace_order(${bounded(end)},${bounded(start)}) ${strict ? '>' : '>='} 0`

const external = (resource: string, dispatch: string) =>
  `${resource}.origin_dispatch_id = ${dispatch}.id AND ${resource}.ownership_state = 'external'
   AND ${resource}.retained_reason IS NOT 'legacy_ambiguous'`

// Dispatch creation can precede assignment. An external handover gives a tighter boundary.
// A child cannot itself occupy its creator's terminal or session, even at disjoint times.
const competingOwner = `(n.rowid = d.rowid OR (n.rowid <> p.rowid AND CASE
  WHEN n.rowid > d.rowid THEN p.status IN ('pending','dispatched')
    OR ${overlaps('p.completed_at', 'n.created_at')}
  WHEN n.status IN ('pending','dispatched') THEN 1
  WHEN handover.created_at IS NOT NULL THEN ${overlaps('n.completed_at', 'handover.created_at', true)}
  ELSE n.rowid > p.rowid OR ${overlaps('n.completed_at', 'd.created_at')} END
  AND NOT EXISTS (SELECT 1 FROM worker_terminal_resources later
    WHERE later.owner_dispatch_id = n.id AND ${external('later', 'n')}
      AND NOT (${overlaps('p.completed_at', 'later.created_at', true)}))))`

// Avoid rescanning an unbounded assignment history for each child of a busy creator.
const contested = (key: string, matches = competingOwner, table = 'dispatch_contexts') => `CASE
  WHEN EXISTS (SELECT 1 FROM ${table} n WHERE ${key} LIMIT 1 OFFSET (?2 - 1)) THEN 1
  ELSE EXISTS (SELECT 1 FROM ${table} n WHERE ${key} AND ${matches}) END`

const session = (claim: 'p' | 'd', handle = `${claim}.assignee_handle`) => `orca_trace_session(
  ${bounded(`${claim}.assignee_orca_session_id`, 128)},${bounded(handle, 256)},
  ${bounded(`${claim}.process_incarnation`, 256)},
  ${bounded(handle === 'd.creator_handle' ? 'coalesce(d.creator_pane_key,p.assignee_pane_key)' : `${claim}.assignee_pane_key`, 256)})`

const unassigned = `(d.assignee_handle IS NULL AND d.assignee_orca_session_id IS NULL
  AND d.assignee_pane_key IS NULL AND d.process_incarnation IS NULL
  AND d.host_scope IS NULL AND d.consumer_generation = 0)`

const conflictingIdentity = `(
  EXISTS (SELECT 1 FROM removed_orchestration_work INDEXED BY idx_removed_orchestration_work_entity
    WHERE entity_id = d.id AND (kind = 'dispatch' OR (kind = 'worker' AND w.dispatch_id IS NOT NULL)
      OR kind = 'remote_worker'))
  OR EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE dispatch_id = d.id)
  OR EXISTS (SELECT 1 FROM remote_dispatches WHERE dispatch_id = d.id)
  OR EXISTS (SELECT 1 FROM attempt_observation_facts fact
    WHERE fact.dispatch_id = d.id AND fact.task_id IS NOT d.task_id))`

// An attempt inherits its predecessor's count. Failed reports need not increment it.
const brokenRetry = `(
  typeof(d.failure_count) <> 'integer'
  OR d.failure_count NOT BETWEEN coalesce(prior.failure_count,0)
    AND coalesce(prior.failure_count,0) + (w.state <> 'stopped' AND d.status <> 'completed')
  OR (d.failure_count >= ${DISPATCH_CIRCUIT_BREAK_FAILURES}) <> (d.status = 'circuit_broken'))`

const paneMatch = (a: string, b: string) =>
  `orca_trace_party(NULL,${bounded(a, 256)},NULL,${bounded(b, 256)})`

// Earlier matching Dispatches in this bounded Run. No terminal identity leaves SQLite.
const priorAssignments = `(SELECT group_concat(${bounded('other.id')})
  FROM dispatch_contexts other INDEXED BY idx_dispatch_contexts_run
  WHERE other.run_id = r.id AND other.rowid < d.rowid AND other.task_id <> d.task_id
    AND (other.assignee_handle = d.assignee_handle
         OR other.assignee_orca_session_id = d.assignee_orca_session_id
         OR ${paneMatch('other.assignee_pane_key', 'd.assignee_pane_key')} = 1))`

// Only owned resources transfer. Release clears ownership and ends the binding check.
const custodyConflict = `(
  res.ownership_state NOT IN ('owned','external','released')
  OR (res.ownership_state = 'released') <> (res.release_state = 'released')
  OR (res.release_state = 'released') <> (res.release_completed_at IS NOT NULL)
  OR (res.release_state IN ('requested','releasing','unknown','released') AND res.release_requested_at IS NULL)
  OR (res.ownership_state = 'external' AND
      (res.origin_dispatch_id <> d.id OR d.assignee_handle IS NULL))
  OR (d.assignee_handle IS NOT NULL AND res.release_state <> 'released' AND (
    res.terminal_handle IS NOT d.assignee_handle
    OR (res.pane_key IS NOT d.assignee_pane_key AND
        (d.assignee_orca_session_id IS NOT NULL OR ${paneMatch('res.pane_key', 'd.assignee_pane_key')} <> 1))
    OR res.process_incarnation IS NOT d.process_incarnation)))`

const creatorPane = 'coalesce(p.assignee_pane_key,d.creator_pane_key)'

const paneSuffix = (pane: string) => `${pane} IS NOT NULL
  AND substr(${pane},instr(${pane},':')+1) = substr(${creatorPane},instr(${creatorPane},':')+1)`
const samePane = (pane: string) => `${paneMatch(pane, creatorPane)} <> 0`

// A restart can change the local incarnation. The child records only its creator's pane and handle.
const competingAttachment = contested(
  paneSuffix('n.pane_key'),
  `${samePane('n.pane_key')} AND n.process_incarnation IS NOT NULL
   AND (p.consumer_generation > 1 OR p.process_incarnation IS NULL OR n.process_incarnation = p.process_incarnation)
   AND ${overlaps('d.created_at', 'n.created_at')}
   AND (${potentiallyLiveRemoteAttachmentSql('n.state')}
        OR ${overlaps('n.updated_at', 'd.created_at')})`,
  'remote_dispatch_attachments'
)

const host = `CASE
  WHEN octet_length(d.host_scope)>1024 OR octet_length(res.host_scope)>1024 THEN 2
  ELSE orca_trace_host(d.host_scope,res.host_scope,${bounded('d.assignee_handle', 256)},
    ${bounded('res.terminal_handle', 256)}) END`

// remoteHoldOnTask without selecting its placement or report payloads.
const placementFacts = `
  (link.state = 'open' AND (item.state = 'reserved' OR (
    item.state = 'accepted' AND m.task_settled_here = 0
    AND (t.status = 'dispatched' OR NOT orca_trace_terminal(
      ${bounded('m.status')}, ${bounded('m.worker_state')}))
    AND NOT EXISTS (SELECT 1 FROM dispatch_contexts local WHERE local.task_id = item.task_id
        AND local.status IN ('pending','dispatched'))))) AS held,`
const mismatchedMirror = `OR (m.dispatch_id IS NOT NULL AND
  (m.run_id, m.task_id, m.conversation_id, m.environment_id)
  IS NOT (item.run_id, item.task_id, item.conversation_id, item.environment_id))`

// A placement can hold a Task even when the recorded Run is wrong.
const remoteScope = (table: 'remote_placements' | 'remote_dispatches') => `
 SELECT item.rowid AS seq,
        CASE WHEN item.dispatch_id <> '' THEN ${bounded('item.dispatch_id')} END AS id,
        ${table === 'remote_placements' ? placementFacts : ''}
        (item.run_id IS NOT ?1 OR (t.id IS NOT NULL AND t.run_id IS NOT ?1)
          OR (link.run_id IS NOT NULL AND (link.run_id IS NOT ?1 OR link.environment_id IS NOT item.environment_id))
          ${table === 'remote_placements' ? mismatchedMirror : ''}) AS conflict
 FROM ${table} item LEFT JOIN tasks t ON t.id = item.task_id
 LEFT JOIN remote_run_links link ON link.conversation_id = item.conversation_id
 ${table === 'remote_placements' ? "LEFT JOIN remote_dispatches m ON m.dispatch_id = nullif(item.dispatch_id,'')" : ''}
 WHERE item.run_id = ?1 OR item.task_id IN (SELECT id FROM tasks WHERE run_id = ?1 LIMIT ?2)
   OR item.conversation_id IN (SELECT conversation_id FROM remote_run_links WHERE run_id = ?1 LIMIT ?2)
 LIMIT ?2`

// ?1 selects one Run. ?2 includes an overflow row. No removed records or message bodies are read.
export const RUN_TRACE_QUERY = `WITH placements AS MATERIALIZED (${remoteScope('remote_placements')}),
mirrors AS MATERIALIZED (${remoteScope('remote_dispatches')})
SELECT d.rowid IS NOT NULL AS present, ${bounded('d.id')} AS dispatchId,
       ${bounded('d.task_id')} AS taskId, ${bounded('d.status')} AS dispatchStatus,
       ${bounded('prior.id')} AS retryOf,
       ${bounded('p.id')} AS creator,
       ((d.retry_of_dispatch_id IS NOT NULL AND prior.id IS NULL)
        OR EXISTS (SELECT 1 FROM dispatch_contexts retry WHERE retry.retry_of_dispatch_id = d.id
                   AND (retry.run_id IS NOT r.id OR retry.task_id IS NOT d.task_id))
        OR (d.follow_up_of_dispatch_id IS NOT NULL AND follow.id IS NULL)
        OR EXISTS (SELECT 1 FROM dispatch_contexts next WHERE next.follow_up_of_dispatch_id = d.id
                   AND next.run_id IS NOT r.id)
        OR ${brokenRetry}
        OR NOT ${session('d')} OR ${custodyConflict}
        OR typeof(d.consumer_generation) <> 'integer'
        OR d.consumer_generation NOT BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
        -- A failed start can copy an owned terminal identity without handing it over.
        OR (d.consumer_generation = 0 AND (w.state = 'succeeded' OR res.ownership_state = 'external'
            OR res.origin_dispatch_id <> d.id))
        OR typeof(d.depth) <> 'integer' OR d.depth NOT BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
        OR (d.creator_dispatch_id IS NULL AND d.depth <> 1)
        OR (d.creator_dispatch_id IS NOT NULL AND
          (p.id IS NULL OR p.rowid >= d.rowid OR p.consumer_generation <= 0
           OR p.depth+1 <> d.depth OR p.task_id = d.task_id OR p.assignee_handle IS NULL
           OR (d.creator_orca_session_id IS NOT NULL AND d.creator_orca_session_id IS NOT p.assignee_orca_session_id)
           OR (d.creator_handle IS NOT NULL AND NOT ${session('p', 'd.creator_handle')})
           OR (d.creator_handle IS NULL AND (d.creator_orca_session_id IS NULL OR d.creator_pane_key IS NOT NULL))
           OR ${sameParty('p')} <> 0 OR ${sameParty('d', 'd')} <> 0
           OR (d.creator_handle IS NOT NULL AND ${sameParty('d')} <> 1)
           OR ${contested(paneSuffix('n.assignee_pane_key'), `${competingOwner} AND ${samePane('n.assignee_pane_key')}`)}
           OR ${contested('n.assignee_handle IN (p.assignee_handle,d.creator_handle)')}
           OR ${contested('n.assignee_orca_session_id = p.assignee_orca_session_id')}
           OR EXISTS (SELECT 1 FROM dispatch_contexts n WHERE n.task_id = p.task_id
                      AND n.rowid > p.rowid AND n.rowid < d.rowid)))) AS brokenChain,
       ${priorAssignments} AS priorAssignments, (${external('res', 'd')}) AS external,
       ${bounded('follow.id')} AS followUpOf,
       ${bounded('t.status')} AS taskStatus, ${bounded('w.state')} AS workerState,
       ${bounded('t.created_at')} AS taskCreated, ${bounded('w.created_at')} AS workerCreated,
       ${bounded('w.updated_at')} AS workerUpdated,
       f.dispatch_id IS NOT NULL AND w.state = 'failed' AS federatedFailure,
       d.consumer_generation = 0 AND d.assignee_handle IS NOT NULL AS preBoot,
       d.consumer_generation > 0 AND d.assignee_handle IS NOT NULL
         AND d.assignee_pane_key IS NOT NULL AND d.process_incarnation IS NOT NULL AS assigned,
       ${bounded('res.origin_dispatch_id')} AS originId,
       ${bounded('res.prior_owner_dispatch_ids', ownerBytes)} AS priorOwnerIds,
       ${bounded('res.updated_at')} AS custodyUpdated,
       ${bounded('res.release_requested_at')} AS requested, ${bounded('res.release_completed_at')} AS released,
       CASE WHEN res.retained_reason IS NOT 'legacy_ambiguous'
            THEN ${bounded('res.created_at')} END AS custodyCreated,
       ${bounded('d.created_at')} AS created, ${bounded('d.dispatched_at')} AS issued,
       ${bounded('d.completed_at')} AS settled,
       (${unassigned} AND CASE WHEN f.dispatch_id IS NULL THEN w.state IN ('failed','stopped','abandoned')
          ELSE w.agent_terminal_handle IS NULL OR f.remote_terminal_handle IS NULL END) AS provisional,
       -- A federated home records the terminal on its federation row instead of the local Dispatch.
       (w.dispatch_id IS NOT NULL AND CASE WHEN f.dispatch_id IS NOT NULL THEN
          NOT ${unassigned} OR w.agent_terminal_handle IS NOT f.remote_terminal_handle
        WHEN d.assignee_handle IS NULL THEN NOT ${unassigned} OR w.agent_terminal_handle IS NOT NULL
        ELSE w.agent_terminal_handle IS NOT d.assignee_handle END) AS mismatch,
       ${bounded('d.capability_revoked_at')} AS revoked, ${bounded('r.created_at')} AS runCreated,
       (SELECT ${bounded('recorded_since')} FROM removed_orchestration_work_coverage WHERE singleton = 1) AS tracked,
       EXISTS (SELECT 1 FROM removed_orchestration_work WHERE run_id = ?1) AS removed,
       (SELECT count(*) FROM placements) AS placementCount,
       (SELECT count(*) FROM mirrors) AS mirrorCount,
       EXISTS (SELECT 1 FROM placements WHERE held) AS remoteHeld,
       ${host} AS host,
       (r.home_database IS NOT 'this_database'
        OR EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE home_run_id = ?1)
        OR (p.id IS NOT NULL AND d.creator_handle IS NOT NULL AND ${competingAttachment})
        OR EXISTS (SELECT 1 FROM peer_runs WHERE run_id = ?1)
        OR EXISTS (SELECT 1 FROM remote_run_links WHERE run_id = ?1)
        OR EXISTS (SELECT 1 FROM mirrors)
        OR EXISTS (SELECT 1 FROM remote_dispatch_attachments WHERE dispatch_id = nullif(d.creator_dispatch_id,''))
        OR f.dispatch_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM federated_dispatches WHERE dispatch_id = nullif(d.creator_dispatch_id,''))) AS remote,
       ((t.run_id IS NOT NULL AND t.run_id IS NOT ?1)
        OR EXISTS (SELECT 1 FROM placements WHERE conflict)
        -- Long IDs share a bounded sentinel. Compare originals inside SQLite.
        OR EXISTS (SELECT 1 FROM placements a JOIN placements b ON a.id = b.id AND a.seq < b.seq
           WHERE a.id <> '' OR (SELECT dispatch_id FROM remote_placements WHERE rowid = a.seq)
                             = (SELECT dispatch_id FROM remote_placements WHERE rowid = b.seq))
        OR EXISTS (SELECT 1 FROM mirrors WHERE conflict)
        OR ${conflictingIdentity}
        OR (prior.id IS NOT NULL AND (prior.task_id IS NOT d.task_id OR prior.run_id IS NOT r.id))
        OR (prior.id IS NULL AND EXISTS (SELECT 1 FROM remote_dispatches m
            WHERE m.dispatch_id = nullif(d.retry_of_dispatch_id,'') AND (m.task_id IS NOT d.task_id OR m.run_id IS NOT r.id)))
        OR EXISTS (SELECT 1 FROM placements a JOIN remote_placements item ON item.rowid = a.seq
           WHERE a.id = ${bounded('d.retry_of_dispatch_id')} AND item.dispatch_id = d.retry_of_dispatch_id
             AND item.task_id IS NOT d.task_id)
        OR EXISTS (SELECT 1 FROM placements WHERE id = d.id)) AS conflict,
       (SELECT CASE WHEN max(conflict) THEN 'conflict'
                    -- A moved retry can leave a known Task with only the first attempt.
                    WHEN count(*) = ?2 OR max(missing) OR EXISTS (
                      SELECT 1 FROM attempt_observation_facts seen
                      LEFT JOIN dispatch_contexts claim ON claim.id = seen.dispatch_id
                      WHERE seen.task_id IN (SELECT id FROM tasks WHERE run_id = ?1 LIMIT ?2)
                        AND (claim.task_id IS NOT seen.task_id OR claim.run_id IS NOT ?1)
                    ) THEN 'incomplete' END FROM (
          SELECT dc.rowid IS NOT NULL AND dc.run_id IS NOT ?1 AS conflict,
                 dc.rowid IS NULL AND own.status IN ('completed','failed','dispatched') AS missing
          FROM tasks own LEFT JOIN dispatch_contexts dc ON dc.task_id = own.id
          WHERE own.run_id = ?1 LIMIT ?2
       )) AS ownership
FROM runs r
LEFT JOIN dispatch_contexts d ON d.run_id = r.id
-- A helper Run can have a creator outside this snapshot. Never project that ID.
LEFT JOIN dispatch_contexts p ON p.id = d.creator_dispatch_id AND p.run_id = r.id
LEFT JOIN worker_terminal_resources handover ON handover.owner_dispatch_id = p.id AND ${external('handover', 'p')}
LEFT JOIN dispatch_contexts follow ON follow.id = d.follow_up_of_dispatch_id AND follow.run_id = r.id
LEFT JOIN dispatch_contexts prior ON prior.id = nullif(d.retry_of_dispatch_id,'')
LEFT JOIN tasks t ON t.id = d.task_id
LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
LEFT JOIN federated_dispatches f ON f.dispatch_id = d.id
LEFT JOIN worker_terminal_resources res ON res.owner_dispatch_id = d.id
WHERE r.id = ?1 AND r.legacy = 0
ORDER BY d.rowid LIMIT ?2`

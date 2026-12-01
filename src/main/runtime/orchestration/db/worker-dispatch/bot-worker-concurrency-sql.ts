const LOCAL_OCCUPYING_CTE_SQL = `
  WITH occupying_ids(id) AS (
    SELECT w.dispatch_id AS id
    FROM worker_dispatches w
    WHERE w.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
      AND NOT EXISTS (
        SELECT 1 FROM worker_terminal_resources r
        WHERE r.owner_dispatch_id = w.dispatch_id
          AND r.release_state = 'released'
      )
    UNION
    SELECT d.id
    FROM dispatch_contexts d
    WHERE d.status IN ('pending', 'dispatched')
      AND NOT EXISTS (
        SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id
      )
    UNION
    SELECT r.owner_dispatch_id AS id
    FROM worker_terminal_resources r
    WHERE r.ownership_state = 'owned'
      AND (
        (r.release_state = 'retained' AND r.retained_reason IN ('user_kept', 'user_requested'))
        OR (
          r.user_retained_slot = 1
          AND r.release_state IN ('not_requested', 'requested', 'releasing', 'unknown')
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM worker_dispatches rw
        JOIN dispatch_contexts rd ON rd.id = rw.dispatch_id
        JOIN dispatch_contexts od ON od.id = r.owner_dispatch_id
        WHERE rw.replaces_dispatch_id = r.owner_dispatch_id
          AND rw.state IN ('starting', 'start_unknown')
          AND rd.bot_id IS NOT NULL
          AND rd.bot_id = od.bot_id
      )
  )
`

export const LOCAL_OCCUPYING_BY_BOT_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT d.id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id = ?
`

export const LOCAL_OCCUPYING_LEGACY_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT
    d.id,
    d.bot_id,
    d.run_id,
    d.creator_dispatch_id,
    d.creator_handle,
    d.creator_orca_session_id,
    d.follow_up_of_dispatch_id,
    d.retry_of_dispatch_id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id IS NULL
`

export const LOCAL_OCCUPYING_ALL_TAGGED_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT d.id, d.bot_id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id IS NOT NULL
`

// Matches REMOTE_LIVE (task_settled_here <> ABANDONED_HERE = 2): unanswered stops and kept-open
// remote terminals keep occupying their slot until the paired server confirms release or the
// attempt is abandoned here. Keep the top-level OR predicate syntactically aligned with
// idx_remote_dispatches_bot_id so SQLite uses the partial index, and suppress a settled kept-open
// remote terminal while a durable reserved same-Bot follow-up hold is already accounting for it.
const REMOTE_ACTIVE_PREDICATE_SQL = `
  rd.task_settled_here <> 2
  AND (
    rd.terminal_retained = 1
    OR (rd.worker_state IS NULL AND rd.status IN ('pending', 'dispatched'))
    OR (
      rd.worker_state IS NOT NULL
      AND rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
    )
  )
  AND NOT (
    rd.terminal_retained = 1
    AND NOT (
      (rd.worker_state IS NULL AND rd.status IN ('pending', 'dispatched'))
      OR (
        rd.worker_state IS NOT NULL
        AND rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
      )
    )
    AND EXISTS (
      SELECT 1 FROM remote_follow_up_holds h
      WHERE h.conversation_id = rd.conversation_id
        AND h.target_dispatch_id = rd.dispatch_id
        AND h.state = 'reserved'
        AND h.bot_id = rd.bot_id
    )
  )
`

const remoteReservedSql = (select: string, predicate: string): string => `
  SELECT ${select} FROM remote_placements p
  JOIN remote_run_links l ON l.conversation_id = p.conversation_id AND l.state = 'open'
  WHERE ${predicate} AND p.state = 'reserved'`

const remoteActiveSql = (select: string, predicate: string): string => `
  SELECT ${select} FROM remote_dispatches rd
  JOIN remote_run_links l ON l.conversation_id = rd.conversation_id AND l.state = 'open'
  WHERE ${predicate} AND ${REMOTE_ACTIVE_PREDICATE_SQL}`

const remoteFollowUpHoldSql = (select: string, predicate: string): string => `
  SELECT ${select} FROM remote_follow_up_holds h
  JOIN remote_run_links l ON l.conversation_id = h.conversation_id AND l.state = 'open'
  WHERE ${predicate} AND h.state = 'reserved'`

export const REMOTE_RESERVED_COUNT_BY_BOT_SQL = remoteReservedSql(
  'COUNT(*) AS count',
  'p.bot_id = ?'
)
export const REMOTE_RESERVED_COUNT_OUTSIDE_ENV_SQL = remoteReservedSql(
  'COUNT(*) AS count',
  'p.bot_id = ? AND p.environment_id <> ?'
)
export const REMOTE_RESERVED_ALL_TAGGED_SQL = remoteReservedSql('p.bot_id', 'p.bot_id IS NOT NULL')
export const REMOTE_RESERVED_LEGACY_SQL = remoteReservedSql(
  'p.bot_id, p.run_id, p.creator_orca_session_id, p.environment_id',
  'p.bot_id IS NULL'
)
export const REMOTE_ACTIVE_COUNT_BY_BOT_SQL = remoteActiveSql('COUNT(*) AS count', 'rd.bot_id = ?')
export const REMOTE_ACTIVE_COUNT_OUTSIDE_ENV_SQL = remoteActiveSql(
  'COUNT(*) AS count',
  'rd.bot_id = ? AND rd.environment_id <> ?'
)
export const REMOTE_ACTIVE_BY_DISPATCH_AND_BOT_SQL = remoteActiveSql(
  '1 AS matched',
  'rd.dispatch_id = ? AND rd.bot_id = ?'
)
export const REMOTE_ACTIVE_BY_DISPATCH_OUTSIDE_ENV_SQL = remoteActiveSql(
  '1 AS matched',
  'rd.dispatch_id = ? AND rd.bot_id = ? AND rd.environment_id <> ?'
)
export const REMOTE_ACTIVE_ALL_TAGGED_SQL = remoteActiveSql('rd.bot_id', 'rd.bot_id IS NOT NULL')
export const REMOTE_ACTIVE_LEGACY_SQL = remoteActiveSql(
  'rd.dispatch_id, rd.bot_id, rd.run_id, rd.creator_orca_session_id, rd.environment_id',
  'rd.bot_id IS NULL'
)
export const REMOTE_FOLLOW_UP_HOLD_COUNT_BY_BOT_SQL = remoteFollowUpHoldSql(
  'COUNT(*) AS count',
  'h.bot_id = ?'
)
export const REMOTE_FOLLOW_UP_HOLD_COUNT_OUTSIDE_ENV_SQL = remoteFollowUpHoldSql(
  'COUNT(*) AS count',
  'h.bot_id = ? AND h.environment_id <> ?'
)
export const REMOTE_FOLLOW_UP_HOLD_ALL_TAGGED_SQL = remoteFollowUpHoldSql('h.bot_id', '1 = 1')

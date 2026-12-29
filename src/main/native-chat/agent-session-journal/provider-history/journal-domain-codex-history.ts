import { nativeCopyIds, usableJournalHistoryOrigin } from '../context-epochs/journal-history-origin'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalPosition } from '#shared/agent-session/journal/agent-session-journal-types'
import { compareAgentJournalPositions } from '#shared/agent-session/journal/agent-session-journal-position'
import { codexHelperRecovery } from './journal-domain-codex-recovery'
import { helperView } from '../../../codex/history/journal-views/codex-history-helper-view'
import type { CodexHistoryJournalView } from '../../../codex/history/journal-views/codex-history-journal-view'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { readJournalDomainEntity } from '../chat-reads/journal-domain-entity-read'

export type CodexHistoryRead = {
  threadId: string
  lineageThreadIds?: readonly string[]
  helper: boolean
  helperCards: boolean
  savedSpawns?: boolean
  workingHelpers?: ReadonlyMap<string, string | null>
  blocked?: ReadonlySet<string>
}

function cards({ db, prefix }: JournalSqlScope) {
  const workingRuns = new Map<string, string>()
  const workingHelpers = new Map<string, string | null>()
  const settledHelpers = new Set<string>()
  // Only root cards have name memberships. Nested cards can occur on any child message.
  for (const row of db
    .prepare(`WITH candidates AS (
    SELECT DISTINCT item_id FROM journal_item_subagent_names WHERE session_id=? AND epoch=? AND hidden=0
    UNION ALL SELECT item_id FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND root=0)
    SELECT json_extract(b.value,'$.id') AS id,json_extract(b.value,'$.parentId') AS parent,
    json_extract(b.value,'$.state') AS state,json_extract(b.value,'$.run') AS run
    FROM candidates c CROSS JOIN journal_items i ON i.session_id=? AND i.epoch=? AND i.item_id=c.item_id,
    json_each(i.payload_json,'$.body.blocks') b
    WHERE i.hidden=0 AND json_extract(b.value,'$.type')='subagent' ORDER BY i.ordinal,b.key`)
    .iterate(...prefix, ...prefix, ...prefix)) {
    const id = String(row.id)
    if (row.state === 'working') {
      workingRuns.set(id, String(row.run ?? ''))
      workingHelpers.set(id, row.parent === null ? null : String(row.parent))
      settledHelpers.delete(id)
    } else {
      settledHelpers.add(id)
      workingRuns.delete(id)
      workingHelpers.delete(id)
    }
  }
  return {
    workingHelpers,
    workingRuns,
    settledHelpers,
    hadHelpers: workingHelpers.size + settledHelpers.size > 0
  }
}

const visible = 'session_id=? AND epoch=? AND hidden=0'
const candidatesSql = (threadPlaceholders: string) =>
  `SELECT rowid FROM journal_items INDEXED BY journal_items_codex_turn
    WHERE ${visible} AND codex_thread_id IN (${threadPlaceholders}) AND codex_turn_id IS NOT NULL
    UNION SELECT rowid FROM journal_items INDEXED BY journal_items_named_turn WHERE ${visible} AND turn_id IS NOT NULL
    UNION SELECT rowid FROM journal_items INDEXED BY journal_items_unsettled WHERE ${visible} AND (lifecycle_state IN ('running','pending') OR live_work=1)
    UNION SELECT rowid FROM journal_items INDEXED BY journal_items_kind WHERE ${visible} AND kind='status'
    UNION SELECT rowid FROM journal_items INDEXED BY journal_items_user_message WHERE ${visible} AND kind='message' AND message_role='user'`

/** A fork can inherit a parent's turn; its opener names the parent rollout. */
function importedTurnThread(
  lineage: ReadonlySet<string>,
  key: string,
  turnId: string,
  opener: string
): string | undefined {
  const id = parseAgentJournalItemKey(key)
  const open = parseAgentJournalItemKey(opener)
  return id?.provider === 'legacy' &&
    id.agent === 'codex' &&
    lineage.has(id.sessionId) &&
    id.recordId === `turn-lifecycle:${turnId}` &&
    open?.provider === 'legacy' &&
    open.agent === 'codex' &&
    open.sessionId === id.sessionId &&
    open.recordId.startsWith(`${id.sessionId}:`)
    ? id.sessionId
    : undefined
}

function hasLegacyCodexRows(scope: JournalSqlScope, lineageList: readonly string[]): boolean {
  const query = scope.db.prepare(
    `SELECT 1 FROM journal_items WHERE ${visible} AND root=1 AND item_id>=? AND item_id<? AND kind IN ('message','tool-call') LIMIT 1`
  )
  return lineageList.some((id) => {
    const legacy = agentJournalItemKey({
      provider: 'legacy',
      agent: 'codex',
      sessionId: id,
      recordId: ''
    })
    return !!query.get(...scope.prefix, legacy, `${legacy.slice(0, -1)};`)
  })
}

function matchCodexLineageOrigin(
  rawOrigin: Parameters<typeof usableJournalHistoryOrigin>[0],
  lineage: ReadonlySet<string>
) {
  const origin = usableJournalHistoryOrigin(rawOrigin)
  const importedAt =
    origin?.kind === 'legacy_import' &&
    origin.providerHandle.kind === 'codex' &&
    lineage.has(origin.providerHandle.threadId)
      ? origin.importedAt
      : null
  const copy =
    origin?.kind === 'native_copy' &&
    origin.unit === 'codex-turn' &&
    origin.agent === 'codex' &&
    origin.providerHandle.kind === 'codex' &&
    lineage.has(origin.providerHandle.threadId)
      ? origin
      : null
  return { importedAt, copy }
}

function recordLineageTurnThread(
  turnThreads: Map<string, string>,
  helper: boolean,
  headThreadId: string,
  turnId: string,
  sourceThreadId: string
): void {
  if (!helper && sourceThreadId !== headThreadId) {
    turnThreads.set(turnId, sourceThreadId)
  }
}

export function readJournalDomainCodexHistory(
  scope: JournalSqlScope,
  {
    threadId,
    lineageThreadIds,
    helper,
    helperCards,
    savedSpawns,
    workingHelpers,
    blocked
  }: CodexHistoryRead
): CodexHistoryJournalView {
  const lineage = helper ? new Set([threadId]) : new Set([threadId, ...(lineageThreadIds ?? [])])
  const lineageList = [...lineage]
  const turnThreads = new Map<string, string>()
  const { db, prefix, epoch } = scope
  const presence = readJournalDomainEntity(scope, { kind: 'has-items' })
  if (presence.kind !== 'has-items') {
    throw new Error('invalid-history-presence')
  }
  const { hasItems: hasRows } = presence
  const runningTools = new Set<string>()
  const helperRunning: AgentJournalPosition[] = []
  /** A helper's turns by where their first saved row sits. */
  const helperTurnStarts = new Map<string, AgentJournalPosition>()
  const known = new Set<string>()
  const nativePromptKeys = new Set<string>()
  const lifecycles = new Set<string>()
  const spawns = new Map<string, { id: string; label: string | null }[]>()
  const assistants = new Set<string>()
  const replySlots = new Map<string, number>()
  /** Running tool rows' turn rows (a command's own key names its item, its scope its turn). */
  const openScopes = new Set<string>()
  const refreshTurns = new Set<string>()
  const turnOfRow = new Map<string, string>()
  let unfinishedImport: string | undefined
  let latest: string | null = null
  let latestPosition: AgentJournalPosition | null = null
  let outsidePos: AgentJournalPosition | null = null
  let nativePos: AgentJournalPosition | null = null
  const newer = (a: AgentJournalPosition | null, b: AgentJournalPosition) =>
    a === null || compareAgentJournalPositions(b, a) > 0 ? b : a
  const note = (turnId: string, position: AgentJournalPosition): void => {
    known.add(turnId)
    if (latestPosition === null || compareAgentJournalPositions(position, latestPosition) > 0) {
      latest = turnId
      latestPosition = position
    }
  }

  const helperState = helperCards ? cards(scope) : undefined
  const recovery =
    helper || savedSpawns
      ? codexHelperRecovery(scope, helperState?.workingHelpers, workingHelpers, blocked)
      : null
  const source = helper
    ? `INDEXED BY journal_items_producer_attempt WHERE ${visible} AND producer_agent_id=?`
    : `WHERE rowid IN (${candidatesSql(lineageList.map(() => '?').join(','))}) AND root=1`
  const args = helper
    ? [...prefix, threadId]
    : [...prefix, ...lineageList, ...prefix, ...prefix, ...prefix, ...prefix]
  for (const row of db
    .prepare(`SELECT item_id,sequence,sequence_index,kind,message_role,turn_id,turn_item_id,
    lifecycle_state,codex_turn_id,codex_thread_id,
    CASE WHEN kind='status' THEN json_extract(payload_json,'$.body.presentation') GLOB 'continued-outside*' END AS outside,
    CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.providerTurnId') END AS provider_turn,
    ${!helper && recovery ? "CASE WHEN kind='turn' THEN json_extract(payload_json,'$.body.codexSpawnedHelpers') END AS spawned," : ''}
    CASE WHEN kind='turn' AND turn_completed_at IS NULL AND json_extract(payload_json,'$.body.startedAt') IS NOT NULL
    AND json_extract(payload_json,'$.body.outcome') IS NULL THEN json_extract(payload_json,'$.body.userItemId') END AS unended_opener,
    CASE WHEN kind='status' THEN json_extract(payload_json,'$.body.providerFrame.provider')='codex'
    AND json_extract(payload_json,'$.body.providerFrame.kind')='item:dynamicToolCall' END AS dynamic
    FROM journal_items ${source} AND kind IN ('message','tool-call','diff','approval','question','status','turn')
    ORDER BY ordinal`)
    .iterate(...args)) {
    const itemId = String(row.item_id)
    const position = { sequence: Number(row.sequence), index: Number(row.sequence_index) }
    const refresh =
      (row.kind === 'tool-call' && row.lifecycle_state === 'running') || row.dynamic === 1
    if (refresh && helper) {
      helperRunning.push(position)
      if (row.kind === 'tool-call') {
        runningTools.add(itemId)
      }
    }
    if (refresh && row.turn_item_id !== null) {
      openScopes.add(String(row.turn_item_id))
    }
    if (row.outside === 1) {
      outsidePos = newer(outsidePos, position)
    }
    if (row.message_role === 'user' && parseAgentJournalItemKey(itemId)?.provider === 'orca') {
      nativePromptKeys.add(itemId)
      nativePos = newer(nativePos, position)
    }
    let turnId: string | null = null
    if (row.codex_turn_id !== null) {
      if (typeof row.codex_thread_id === 'string' && lineage.has(row.codex_thread_id)) {
        turnId = String(row.codex_turn_id)
        recordLineageTurnThread(turnThreads, helper, threadId, turnId, row.codex_thread_id)
      }
    } else if (row.provider_turn) {
      turnId = String(row.provider_turn)
    } else if (row.turn_id !== null) {
      const id = parseAgentJournalItemKey(itemId)
      if (
        id?.provider === 'legacy' &&
        id.agent === 'codex' &&
        id.recordId.startsWith('turn-lifecycle:')
      ) {
        turnId = String(row.turn_id)
      }
    }
    if (!turnId) {
      continue
    }
    if (refresh) {
      refreshTurns.add(turnId)
    }
    if (row.message_role === 'assistant') {
      assistants.add(turnId)
      const key = helper && parseAgentJournalItemKey(itemId)
      if (key && key.provider === 'codex') {
        replySlots.set(turnId, Math.max(key.ordinal, replySlots.get(turnId) ?? 0))
      }
    }
    if (row.kind === 'turn') {
      turnOfRow.set(itemId, turnId)
      const importedFrom =
        typeof row.unended_opener === 'string'
          ? importedTurnThread(lineage, itemId, turnId, row.unended_opener)
          : undefined
      if (importedFrom !== undefined) {
        unfinishedImport = turnId
        recordLineageTurnThread(turnThreads, helper, threadId, turnId, importedFrom)
      }
      if (!helper && recovery && typeof row.spawned === 'string') {
        const children: { id: string; label: string | null }[] = JSON.parse(row.spawned)
        if (!children.length) {
          refreshTurns.add(turnId)
        }
        const missing = children.filter(recovery.needsReplay)
        if (missing.length) {
          spawns.set(turnId, missing)
        }
      }
    }
    if (
      row.turn_id !== null &&
      row.lifecycle_state !== 'running' &&
      row.lifecycle_state !== 'unverifiable'
    ) {
      lifecycles.add(turnId)
    }
    const start = helperTurnStarts.get(turnId)
    if (helper && (!start || compareAgentJournalPositions(position, start) < 0)) {
      helperTurnStarts.set(turnId, position)
    }
    note(turnId, position)
  }
  if (helper) {
    const { version: limited, retryAfter } = recovery!.limit(threadId)
    return helperView({
      epoch,
      limited,
      retryAfter,
      snapshots: recovery?.snapshots(threadId),
      known,
      assistants,
      replySlots,
      latest,
      latestPosition,
      hasRows,
      running: helperRunning,
      runningTools,
      starts: helperTurnStarts
    })
  }

  const metadata = readJournalDomainEntity(scope, { kind: 'metadata' })
  if (metadata.kind !== 'metadata') {
    throw new Error('invalid-history-metadata')
  }
  const rawOrigin = metadata.historyOrigin
  const hasLegacy = hasLegacyCodexRows(scope, lineageList)
  const captured: string[] = []
  const unresolvedIds = new Set<string>()
  const accepted = db
    .prepare(`SELECT a.message_id,a.accepted_sequence,a.codex_thread_id,a.codex_turn_id,i.sequence,i.sequence_index
    FROM journal_submission_attempts a LEFT JOIN journal_items i ON i.session_id=a.session_id AND i.epoch=a.epoch
    AND i.item_id=a.item_id AND i.hidden=0 AND i.kind='message'
    WHERE a.session_id=? AND a.epoch=? AND a.current=1 AND a.accepted_sequence IS NOT NULL`)
    .all(...prefix)
  accepted.sort(
    (a, b) =>
      Number(a.accepted_sequence) - Number(b.accepted_sequence) ||
      String(a.message_id).localeCompare(String(b.message_id))
  )
  for (const row of accepted) {
    nativePromptKeys.add(agentJournalSubmissionKey(String(row.message_id)))
    if (
      typeof row.codex_thread_id === 'string' &&
      lineage.has(row.codex_thread_id) &&
      row.sequence !== null
    ) {
      const position = { sequence: Number(row.sequence), index: Number(row.sequence_index) }
      nativePos = newer(nativePos, position)
      const acceptedTurnId = String(row.codex_turn_id)
      recordLineageTurnThread(turnThreads, false, threadId, acceptedTurnId, row.codex_thread_id)
      note(acceptedTurnId, position)
    }
  }
  for (const row of db
    .prepare(
      `SELECT message_id,dispatch_state FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal,message_id`
    )
    .iterate(...prefix)) {
    captured.push(agentJournalSubmissionKey(String(row.message_id)))
    if (row.dispatch_state === 'pending' || row.dispatch_state === 'unknown') {
      unresolvedIds.add(String(row.message_id))
    }
  }
  const { importedAt, copy } = matchCodexLineageOrigin(rawOrigin, lineage)
  return {
    ...helperState,
    helperQueue: recovery?.queue,
    ...(copy ? { covered: nativeCopyIds(copy) } : {}),
    ...(turnThreads.size ? { turnThreads } : {}),
    origin: rawOrigin,
    epoch,
    nativePromptKeys: new Set([...nativePromptKeys, ...captured.sort()]),
    unresolvedIds,
    known,
    terminal: lifecycles,
    spawns,
    assistants,
    openTools: new Set([
      ...refreshTurns,
      ...[...openScopes].flatMap((row) => turnOfRow.get(row) ?? [])
    ]),
    latest,
    latestPosition,
    hasRows,
    importedAt,
    // Only the newest turn: a reply saved behind later turns would read as the newest answer.
    // Always set, so a refreshed view merged over an older one clears it.
    unfinishedImport:
      importedAt !== null && unfinishedImport === latest ? unfinishedImport : undefined,
    endedOutside:
      outsidePos !== null &&
      (nativePos === null || compareAgentJournalPositions(outsidePos, nativePos) > 0),
    unresolvedOrigin: (hasLegacy || rawOrigin !== null) && importedAt === null && !copy
  }
}

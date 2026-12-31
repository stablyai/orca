import { createCodexViewedImageRecovery } from './journal-codex-viewed-images'
import type { CodexHistoryRecord } from '../../transcript-history/codex/codex-local-history'
import { CodexCompactionHistory } from './codex-compaction-history'
import { readRecord, readString } from '../../../codex/app-server/codex-item-field-readers'
import { codexRolloutItem } from '../../../codex/history/rollouts/codex-rollout-item-projection'
import {
  projectCodexHistoryItem,
  projectCodexHistoryTurn
} from '../../../codex/history/journal-views/codex-history-projection'
import { codexDelegatedPrompt } from '../../../codex/structured/items/codex-delegated-prompt'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { createNewestItemWindow } from './journal-newest-item-window'
import {
  createCodexHistoryPlacement,
  codexHistoryRootStart,
  type CodexHistoryRoot
} from './journal-codex-history-placement'
import {
  isKilledCodexCommand,
  wasKilledByCodexInterrupt,
  type CodexInterruptMark
} from './journal-codex-killed-command'
import {
  boundLegacyImportBody,
  type JournalPayloadLimits
} from '../item-lifecycle/journal-payload-bounds'
import {
  endedJournalReasoning,
  withJournalReasoningLifecycle
} from '../item-lifecycle/journal-reasoning-row'

type Turn = {
  id: string
  root?: CodexHistoryRoot
  complete: boolean
  source: Record<string, unknown>
  userItemId?: string
}
type Fact = {
  bytes: number
  turn?: Turn
  firstTerminal?: number
  interrupted?: boolean
  turnKey?: string
}

type TurnEvent = { turnId: string; turnKey: string; time: number; ordinal: number }

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const TURN_EVENTS = ['task_started', 'task_complete', 'turn_aborted']
const ENDED_TURN_STATUSES = ['completed', 'failed', 'interrupted']
const ENDED_ITEM_STATUSES = ['completed', 'failed', 'declined', 'interrupted']

function endedTurnSource(
  source: Record<string, unknown>,
  payload: Record<string, unknown>,
  time: number
): Record<string, unknown> {
  const ended = payload.error == null ? 'completed' : 'failed'
  return {
    ...source,
    status: payload.type === 'turn_aborted' ? 'interrupted' : ended,
    ...(Number.isFinite(time)
      ? {
          completedAt: typeof payload.completed_at === 'number' ? payload.completed_at : time / 1000
        }
      : {}),
    durationMs: payload.duration_ms
  }
}

export function createCodexHistoryCollector(
  sessionId: string,
  limits: JournalPayloadLimits,
  maxBytes: number
) {
  const window = createNewestItemWindow(maxBytes)
  const facts = new Map<string, Fact>()
  const placement = createCodexHistoryPlacement()
  const compactions = new CodexCompactionHistory(maxBytes)
  let factBytes = 0,
    position = 0,
    segment = '',
    lastStart = -Infinity,
    lastRecordAt = 0,
    lastTurnId: string | null = null
  let interval: CodexInterruptMark | null = null
  const remember = (key: string, fact: Omit<Fact, 'bytes'>) => {
    factBytes -= facts.get(key)?.bytes ?? 0
    const bytes = Buffer.byteLength(JSON.stringify([key, fact])) + 128
    facts.delete(key)
    facts.set(key, { ...fact, bytes })
    factBytes += bytes
    while (factBytes > maxBytes / 2 && facts.size) {
      const [oldKey, old] = facts.entries().next().value!
      facts.delete(oldKey)
      factBytes -= old.bytes
      if (old.turnKey) {
        const turn = facts.get(old.turnKey)?.turn
        if (turn) {
          turn.complete = false
        }
      }
      if (oldKey === interval?.turnKey) {
        interval = null
      }
    }
    window.reserve(factBytes + (interval ? Buffer.byteLength(interval.turnKey) + 64 : 0))
  }
  const store = (
    key: string,
    row: JournalReplacementItem,
    group: CodexHistoryRoot | undefined,
    at: number,
    completedSnapshot = false,
    kind: 'root' | 'opener' | 'item' = 'item'
  ) => {
    const previous = window.get(key)
    placement.set(row, previous, group, at, kind, completedSnapshot)
    compactions.remember(row, previous)
    const turnGroup = placement.get(row)?.turnGroup
    window.upsert(key, row, 128 + (turnGroup ? Buffer.byteLength(JSON.stringify(turnGroup)) : 0))
  }
  const turnRow = (turn: Turn) => {
    const identity = codexTurnLifecycleIdentity(sessionId, turn.id)
    const key = agentJournalItemKey(identity)
    const retained = window.get(key)?.body
    const opener = retained?.kind === 'turn' ? retained.userItemId : undefined
    if (!turn.root && !retained) {
      return
    }
    const row: JournalReplacementItem = {
      identity,
      body: projectCodexHistoryTurn(segment, turn.source, turn.userItemId ?? opener),
      ownerFence: 0,
      turnScope: { kind: 'thread' }
    }
    store(key, row, turn.root, -Infinity, false, 'root')
  }
  const recover = createCodexViewedImageRecovery(sessionId)
  const findImage = (id: string) => {
    const body = window.get(`${segment}:${id}`)?.body
    return body?.kind === 'message'
      ? body.blocks.find((block) => block.type === 'image-ref')
      : undefined
  }
  const beginSegment = (segmentId: string) => {
    recover(null, findImage)
    segment = segmentId
    facts.clear()
    factBytes = 0
    interval = null
    lastStart = -Infinity
    placement.beginSegment()
    lastRecordAt = 0
    lastTurnId = null
    window.reserve(0)
  }
  const recordTurnEvent = (
    payload: Record<string, unknown>,
    { turnId, turnKey, time, ordinal }: TurnEvent
  ) => {
    let turn = facts.get(turnKey)?.turn
    const retained = window.get(agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId)))
    const root = turn?.root ?? placement.turnGroup(retained)
    const opensNewTurn =
      payload.type === 'task_started' &&
      !turn &&
      turnId !== lastTurnId &&
      Number.isFinite(time) &&
      time > lastStart
    if (opensNewTurn) {
      interval = null
      lastStart = time
      lastTurnId = turnId
      turn = { id: turnId, complete: true, source: { id: turnId, status: 'inProgress' } }
    }
    turn ??= { id: turnId, complete: false, source: { id: turnId } }
    const startedAt = codexHistoryRootStart(payload, time)
    turn.root = root ?? (startedAt !== undefined ? placement.root(turnId, startedAt) : undefined)
    turn.source.startedAt ??=
      startedAt ??
      (retained?.body.kind === 'turn' && retained.body.startedAt !== undefined
        ? retained.body.startedAt / 1000
        : undefined)
    if (payload.type !== 'task_started') {
      const wasEnded = ENDED_TURN_STATUSES.includes(String(turn.source.status))
      turn.source = endedTurnSource(turn.source, payload, time)
      if (
        !wasEnded &&
        payload.type === 'turn_aborted' &&
        payload.reason === 'interrupted' &&
        Number.isFinite(time) &&
        time >= lastStart
      ) {
        interval = { at: time, position: ordinal, turnKey }
      }
    }
    remember(turnKey, { turn })
    turnRow(turn)
  }
  const recordItemEvent = (
    payload: Record<string, unknown>,
    recordId: string,
    { turnId, turnKey, time, ordinal }: Omit<TurnEvent, 'turnId'> & { turnId: string | null }
  ) => {
    const item = codexRolloutItem(payload.item)
    if (!item?.id) {
      return
    }
    const turn = facts.get(turnKey)?.turn
    const lifecycleKey = turnId
      ? agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
      : undefined
    const root =
      turn?.root ?? placement.turnGroup(lifecycleKey ? window.get(lifecycleKey) : undefined)
    const key = `${segment}:${item.id}`
    const rowKey = item.type === 'contextCompaction' ? `compaction:${segment}:${turnId}` : key
    const old = facts.get(key)
    const completed = payload.type === 'item_completed'
    if (
      !completed &&
      (placement.get(window.get(rowKey))?.completedSnapshot || old?.firstTerminal !== undefined)
    ) {
      return
    }
    const ended = completed && ENDED_ITEM_STATUSES.includes(String(item.status))
    const firstTerminal = old?.firstTerminal ?? (ended && turn?.complete ? ordinal : undefined)
    const start = finiteNumber(payload.started_at_ms)
    const end = finiteNumber(payload.completed_at_ms)
    const interrupted =
      wasKilledByCodexInterrupt(item, interval, firstTerminal, start, end) ||
      (old?.interrupted === true && isKilledCodexCommand(item))
    const body = projectCodexHistoryItem(item, null, interrupted)
    if (item.type === 'commandExecution') {
      remember(key, { firstTerminal, interrupted, turnKey })
    }
    if (!body) {
      return
    }
    const row: JournalReplacementItem = {
      identity: { provider: 'legacy', agent: 'codex', sessionId, recordId },
      body: boundLegacyImportBody(
        withJournalReasoningLifecycle(body, endedJournalReasoning()),
        limits
      ),
      ownerFence: 0,
      ...(Number.isFinite(time) ? { observedAt: time } : {}),
      turnScope: lifecycleKey ? { kind: 'turn', turnItemId: lifecycleKey } : { kind: 'thread' }
    }
    const opensTurn = item.type === 'userMessage'
    if (turn && (opensTurn || (!turn.userItemId && codexDelegatedPrompt(item) !== null))) {
      // No send opened a delegated turn, so its record names itself.
      turn.userItemId = opensTurn ? agentJournalItemKey(row.identity) : lifecycleKey
      remember(turnKey, { turn })
      turnRow(turn)
    }
    store(
      rowKey,
      row,
      root,
      opensTurn ? -Infinity : (start ?? end ?? lastRecordAt),
      completed,
      opensTurn ? 'opener' : 'item'
    )
  }
  return {
    push(row: JournalReplacementItem) {
      store(`legacy:${position++}`, row, undefined, 0)
    },
    record(descriptor: CodexHistoryRecord) {
      compactions.observe(descriptor)
      const record = descriptor.record
      if (segment !== descriptor.segmentId) {
        beginSegment(descriptor.segmentId)
      }
      if (!descriptor.paginated) {
        return
      }
      recover(record, findImage)
      if (record?.type !== 'event_msg') {
        return
      }
      const payload = readRecord(record.payload)
      const turnId = readString(payload, 'turn_id')
      const time = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN
      if (Number.isFinite(time)) {
        lastRecordAt = time
      }
      const event = { turnKey: `turn:${segment}:${turnId}`, time, ordinal: descriptor.ordinal }
      if (TURN_EVENTS.includes(String(payload.type))) {
        if (turnId) {
          recordTurnEvent(payload, { ...event, turnId })
        }
        return
      }
      if (payload.type === 'item_completed' || payload.type === 'item_started') {
        recordItemEvent(payload, descriptor.recordId, { ...event, turnId })
      }
    },
    items: () => compactions.attach(placement.items(window.items()), window.remainingBytes())
  }
}

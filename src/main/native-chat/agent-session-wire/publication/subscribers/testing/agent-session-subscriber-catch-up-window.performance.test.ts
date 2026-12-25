import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../../../agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../agent-session-attachments/agent-session-attachment-claims'
import { writeJournalDomainCurrentItem } from '../../../../agent-session-journal/items/journal-domain-current-item'
import {
  readJournalDomainHistoryFrame,
  type JournalDomainHistoryRequest,
  type JournalDomainHistoryWork
} from '../../../../agent-session-journal/history/journal-domain-history-page'
import type { SqlAgentSessionJournal } from '../../../../agent-session-journal/store/journal-sql-store'
import { INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../history/agent-session-history-page-bounds'
import {
  AGENT_SESSION_INITIAL_HISTORY_LIMIT,
  type AgentSessionSubscribeEvent
} from '../../../../../../shared/agent-session/agent-session-wire'
import { readAgentJournalTurn } from '../../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  deliverToSubscriber,
  type SubscriberDeliveryPort
} from '../agent-session-subscriber-catch-up'
import type { Subscriber } from '../agent-session-subscribe-input'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const SESSION = 'chat'
const EPOCH = 'epoch'
const TARGET = { sessionId: SESSION, epoch: EPOCH }
const MAX_RETAINED_EVENTS = 4096
const TOOL_PAD = 'x'.repeat(256)

type SeededJournal = {
  db: Database
  headSequence: number
  close: () => void
}

function buildWorkHeavyJournal(turnCount: number, rowsPerTurn = 20): SeededJournal {
  const directory = mkdtempSync(join(tmpdir(), 'orca-catch-up-window-perf-'))
  directories.push(directory)
  const db = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)

  const totalRows = turnCount * rowsPerTurn
  const baseSequence = Math.max(0, 25_300 - totalRows)
  const headSequence = baseSequence + totalRows
  const retainedSequence = Math.max(0, headSequence - MAX_RETAINED_EVENTS)
  const toolsPerTurn = rowsPerTurn - 3
  const now = 1_800_000_000_000

  db.exec('BEGIN IMMEDIATE')
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,retained_sequence,highest_fence)
     VALUES(?,'workspace',?,?,?,1)`
  ).run(SESSION, EPOCH, headSequence, retainedSequence)

  const writeTurn = (turnIndex: number, startSeq: number, startOrdinal: number): void => {
    const turnItemId = `turn-${turnIndex}`
    const turnScope = { kind: 'turn' as const, turnItemId }
    const write = (item: AgentJournalRenderItem, ordinal: number) =>
      writeJournalDomainCurrentItem(db, TARGET, {
        item,
        ordinal,
        hidden: false,
        ownerFence: 1
      })

    write(
      {
        itemId: `user-${turnIndex}`,
        revision: 1,
        sequence: startSeq,
        observedAt: now + startOrdinal,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: `Turn ${turnIndex}` }]
        },
        turnScope: { kind: 'thread' }
      },
      startOrdinal
    )
    write(
      {
        itemId: turnItemId,
        revision: 1,
        sequence: startSeq + 1,
        observedAt: now + startOrdinal + 1,
        body: {
          kind: 'turn',
          turnId: turnItemId,
          state: 'completed',
          userItemId: `user-${turnIndex}`,
          startedAt: now + startOrdinal,
          completedAt: now + startOrdinal + rowsPerTurn,
          outcome: 'success'
        },
        turnScope: { kind: 'thread' }
      },
      startOrdinal + 1
    )
    for (let c = 0; c < toolsPerTurn; c += 1) {
      write(
        {
          itemId: `tool-${turnIndex}-${c}`,
          revision: 1,
          sequence: startSeq + 2 + c,
          observedAt: now + startOrdinal + 2 + c,
          body: {
            kind: 'tool-call',
            name: 'Bash',
            input: { cmd: `echo ${turnIndex}-${c}` },
            state: 'completed',
            output: { head: TOOL_PAD, byteLength: TOOL_PAD.length, digest: 'd', truncated: false }
          },
          turnScope
        },
        startOrdinal + 2 + c
      )
    }
    write(
      {
        itemId: `reply-${turnIndex}`,
        revision: 1,
        sequence: startSeq + rowsPerTurn - 1,
        observedAt: now + startOrdinal + rowsPerTurn - 1,
        body: {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text: `Reply ${turnIndex}` }]
        },
        turnScope
      },
      startOrdinal + rowsPerTurn - 1
    )
  }

  // Write the newest window through the real domain writer; clone its template row shape for deep history.
  const exactTurns = Math.min(turnCount, Math.ceil(1_200 / rowsPerTurn))
  const bulkTurns = turnCount - exactTurns
  if (bulkTurns > 0) {
    writeTurn(0, baseSequence + 1, 1)
    const templateRows = db
      .prepare(
        `SELECT ordinal, revision, owner_fence, hidden, root, subagent_row, subagent_group_key,
          turn_marker, wire_version, wire_bytes, kind, message_role, turn_id, turn_item_id,
          opener_item_id, context_clear, lifecycle_state, assistant_prose, turn_scope_kind,
          payload_json, wire_json, placement_json
         FROM journal_items WHERE session_id=? AND epoch=? ORDER BY ordinal`
      )
      .all(SESSION, EPOCH)
    const insertItem = db.prepare(
      `INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
        hidden, root, subagent_row, subagent_group_key, turn_marker, wire_version, wire_bytes,
        kind, message_role, turn_id, turn_item_id, opener_item_id, context_clear,
        lifecycle_state, assistant_prose, turn_scope_kind, payload_json, wire_json, placement_json
      ) VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    for (let t = 1; t < bulkTurns; t += 1) {
      const startSeq = baseSequence + t * rowsPerTurn + 1
      const startOrd = t * rowsPerTurn + 1
      for (let offset = 0; offset < templateRows.length; offset += 1) {
        const tmpl = templateRows[offset]!
        const itemId =
          offset === 0
            ? `user-${t}`
            : offset === 1
              ? `turn-${t}`
              : offset === rowsPerTurn - 1
                ? `reply-${t}`
                : `tool-${t}-${offset - 2}`
        insertItem.run(
          SESSION,
          EPOCH,
          itemId,
          startOrd + offset,
          tmpl.revision,
          startSeq + offset,
          tmpl.owner_fence,
          tmpl.hidden,
          tmpl.root,
          tmpl.subagent_row,
          tmpl.subagent_group_key,
          tmpl.turn_marker,
          tmpl.wire_version,
          tmpl.wire_bytes,
          tmpl.kind,
          tmpl.message_role,
          offset === 1 ? `turn-${t}` : null,
          tmpl.turn_item_id,
          tmpl.opener_item_id,
          tmpl.context_clear,
          tmpl.lifecycle_state,
          tmpl.assistant_prose,
          tmpl.turn_scope_kind,
          tmpl.payload_json,
          tmpl.wire_json,
          tmpl.placement_json
        )
      }
    }
  }
  for (let t = bulkTurns; t < turnCount; t += 1) {
    writeTurn(t, baseSequence + t * rowsPerTurn + 1, t * rowsPerTurn + 1)
  }

  const itemBySequence = new Map<number, string>(
    db
      .prepare(
        `SELECT sequence, item_id FROM journal_items
         WHERE session_id=? AND epoch=? AND sequence>?`
      )
      .all(SESSION, EPOCH, retainedSequence)
      .map((row) => [Number(row.sequence), String(row.item_id)])
  )
  const insertEvent = db.prepare(
    `INSERT INTO journal_events(session_id,epoch,sequence,saved_at,changes_json) VALUES(?,?,?,?,?)`
  )
  for (let seq = retainedSequence + 1; seq <= headSequence; seq += 1) {
    const itemId = itemBySequence.get(seq)
    const changes = itemId
      ? JSON.stringify({
          items: [{ itemId, revision: 1, sequence: seq, sequenceIndex: 0 }],
          submissions: [],
          cards: []
        })
      : '{"items":[],"submissions":[],"cards":[]}'
    insertEvent.run(SESSION, EPOCH, seq, now + seq, changes)
  }
  db.exec('COMMIT')

  return { db, headSequence, close: () => db.close() }
}

type RevealMetrics = {
  historyReads: number
  eventReads: number
  headersScanned: number
  framesEmitted: number
  frameType: AgentSessionSubscribeEvent['type'] | undefined
  resetReason: string | undefined
  ownRowsFormed: number
  turnMarkers: number
  payloadBytes: number
  hasOlder: boolean | undefined
  reachedHead: boolean
  liveContextUsagePreserved: boolean
}

async function measureReveal(
  seeded: SeededJournal,
  gap: number,
  options: { boundedFrames?: boolean; seedLiveContextUsage?: boolean } = {}
): Promise<RevealMetrics> {
  const { db, headSequence } = seeded
  let historyReads = 0
  let eventReads = 0
  let headersScanned = 0
  const originalPrepare = db.prepare.bind(db)
  const wrapped = new Set<object>()
  const spies: { mockRestore: () => void }[] = []

  const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const stmt = originalPrepare(sql)
    const isHeaderScan =
      sql.includes('FROM journal_items item') &&
      sql.includes('ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?')
    const isEventScan = sql.includes('FROM journal_events')
    if ((!isHeaderScan && !isEventScan) || wrapped.has(stmt)) {
      return stmt
    }
    wrapped.add(stmt)
    const originalAll = stmt.all.bind(stmt)
    spies.push(
      vi.spyOn(stmt, 'all').mockImplementation((...args) => {
        const rows = originalAll(...args)
        if (isHeaderScan) {
          headersScanned += rows.length
        }
        if (isEventScan) {
          eventReads += 1
        }
        return rows
      })
    )
    const originalIterate = stmt.iterate.bind(stmt)
    spies.push(
      vi.spyOn(stmt, 'iterate').mockImplementation((...args) => {
        const iter = originalIterate(...args)
        return (function* () {
          for (const row of iter) {
            if (isHeaderScan) {
              headersScanned += 1
            }
            yield row
          }
        })()
      })
    )
    return stmt
  })

  try {
    const headCursor = { epoch: EPOCH, sequence: headSequence }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow SQLite-backed journal adapter for deliverToSubscriber.
    const journal = {
      isClosed: false,
      cursor: () => headCursor,
      readInOrder: async <T>(run: () => Promise<T> | T) => run(),
      history: async (
        request: Omit<JournalDomainHistoryRequest, 'sessionId'>,
        work?: JournalDomainHistoryWork
      ) => {
        historyReads += 1
        return readJournalDomainHistoryFrame(db, { sessionId: SESSION, ...request }, work)
      }
    } as unknown as SqlAgentSessionJournal

    const events: AgentSessionSubscribeEvent[] = []
    const resumeCursor = { epoch: EPOCH, sequence: headSequence - gap }
    let clientState = reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'snapshot',
        sessionId: SESSION,
        fence: 1,
        page: {
          sessionId: SESSION,
          epoch: EPOCH,
          direction: 'tail',
          liveCursor: resumeCursor,
          window: { oldest: null, newest: null, nextCursor: resumeCursor },
          items: [],
          removedItemIds: [],
          submissions: [],
          hasOlder: false,
          hasNewer: false
        }
      }
    })
    if (options.seedLiveContextUsage) {
      clientState = reduceStructuredAgentSession(clientState, {
        type: 'event',
        event: {
          type: 'batch',
          sessionId: SESSION,
          fence: 1,
          batch: {
            cursor: resumeCursor,
            items: [],
            removedItemIds: [],
            submissions: []
          },
          contextUsage: {
            used: {
              kind: 'report',
              model: 'unknown',
              usedTokens: 21_000,
              windowTokens: 200_000,
              percentage: 11,
              categories: [],
              capturedAt: 1_800_000_000_000
            }
          }
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscriber state fields read by deliverToSubscriber.
    const subscriber = {
      id: `sub-${gap}`,
      sessionId: SESSION,
      cursor: { epoch: EPOCH, sequence: headSequence - gap },
      fence: 1,
      boundedFrames: options.boundedFrames === true,
      readsCurrentRequests: false,
      snapshotCatchUp: true,
      emit: () => {}
    } as unknown as Subscriber

    const port: SubscriberDeliveryPort = {
      hooks: { readSessionJournal: () => journal },
      emit: async (_target, event) => {
        events.push(event)
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
      },
      isActive: () => true,
      activity: () => null
    }

    await deliverToSubscriber(port, {
      subscriber,
      journal,
      hostNow: 1_900_000_000_000,
      emitCheckpoint: true
    })

    const first = events[0]
    const items =
      first?.type === 'snapshot' || first?.type === 'reset'
        ? first.page.items
        : first?.type === 'batch'
          ? first.batch.items
          : []
    const payloadBytes = Buffer.byteLength(JSON.stringify(items), 'utf8')
    const turnMarkers = items.filter((item) => readAgentJournalTurn(item.body) !== null).length
    const hasOlder =
      first?.type === 'snapshot' || first?.type === 'reset' ? first.page.hasOlder : undefined

    return {
      historyReads,
      eventReads,
      headersScanned,
      framesEmitted: events.length,
      frameType: first?.type,
      resetReason: first?.type === 'reset' ? first.reset : undefined,
      ownRowsFormed: items.length,
      turnMarkers,
      payloadBytes,
      hasOlder,
      reachedHead: clientState.cursor?.sequence === headSequence,
      liveContextUsagePreserved: clientState.liveContextUsage !== undefined
    }
  } finally {
    prepareSpy.mockRestore()
    for (const spy of spies) {
      spy.mockRestore()
    }
  }
}

// Perf contract: returning to a chat that advanced while away scales independently of total chat length.
describe('subscriber catch-up whole-turn hydrate window perf contract', () => {
  it('keeps reveal reads, header scans, formed rows, and frames constant at 300, 3k, and 30k rows across small and large gaps', async () => {
    const gaps = [0, 50, 300, 25_000] as const
    const bySize = new Map<number, Record<number, RevealMetrics>>()

    for (const totalRows of [300, 3_000, 30_000]) {
      const seeded = buildWorkHeavyJournal(totalRows / 20, 20)
      try {
        const results: Record<number, RevealMetrics> = {}
        for (const gap of gaps) {
          results[gap] = await measureReveal(seeded, gap)
        }
        bySize.set(totalRows, results)

        // Gap 0: cursor compare only, zero history reads.
        expect(results[0]).toMatchObject({
          historyReads: 0,
          eventReads: 0,
          headersScanned: 0,
          framesEmitted: 1,
          frameType: 'batch',
          ownRowsFormed: 0,
          reachedHead: true
        })

        // Gap 50: one forward page in one batch commit.
        expect(results[50]).toMatchObject({
          historyReads: 1,
          eventReads: 1,
          headersScanned: 0,
          framesEmitted: 1,
          frameType: 'batch',
          ownRowsFormed: 50,
          reachedHead: true
        })

        // Gaps > 200: skip forward-page materialization; retained cursors snapshot, compacted cursors reset.
        for (const [largeGap, expectedType, expectedReset] of [
          [300, 'snapshot', undefined],
          [25_000, 'reset', 'cursor_compacted']
        ] as const) {
          const metrics = results[largeGap]!
          expect(metrics.historyReads).toBe(1)
          expect(metrics.eventReads).toBe(0)
          expect(metrics.framesEmitted).toBe(1)
          expect(metrics.frameType).toBe(expectedType)
          expect(metrics.resetReason).toBe(expectedReset)
          expect(metrics.headersScanned).toBe(200)
          expect(metrics.ownRowsFormed).toBeGreaterThan(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
          expect(metrics.ownRowsFormed).toBeLessThanOrEqual(500)
          expect(metrics.payloadBytes).toBeLessThanOrEqual(
            INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES
          )
          expect(metrics.turnMarkers).toBeGreaterThanOrEqual(10)
          expect(metrics.hasOlder).toBe(true)
          expect(metrics.reachedHead).toBe(true)
        }
      } finally {
        seeded.close()
      }
    }

    // Identical counts across 300, 3k, and 30k rows at every gap (payload bytes vary slightly by turn-id digit length).
    const countsOf = (results: Record<number, RevealMetrics>) =>
      Object.fromEntries(
        Object.entries(results).map(([gap, { payloadBytes: _bytes, ...counts }]) => [gap, counts])
      )
    const baseline = countsOf(bySize.get(300)!)
    expect(countsOf(bySize.get(3_000)!)).toEqual(baseline)
    expect(countsOf(bySize.get(30_000)!)).toEqual(baseline)
  })

  it('caps oversized turns at 500 own rows and keeps cold-open tail and bounded phone snapshots at 75 rows', async () => {
    const seeded = buildWorkHeavyJournal(15, 80)
    try {
      const desktop = await measureReveal(seeded, 300)
      expect(desktop.historyReads).toBe(1)
      expect(desktop.eventReads).toBe(0)
      expect(desktop.framesEmitted).toBe(1)
      expect(desktop.frameType).toBe('snapshot')
      expect(desktop.headersScanned).toBe(501)
      expect(desktop.ownRowsFormed).toBe(500)
      expect(desktop.payloadBytes).toBeLessThanOrEqual(INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES)

      const phone = await measureReveal(seeded, 300, { boundedFrames: true })
      expect(phone.historyReads).toBe(1)
      expect(phone.eventReads).toBe(0)
      expect(phone.ownRowsFormed).toBe(AGENT_SESSION_INITIAL_HISTORY_LIMIT)

      const coldTail = readJournalDomainHistoryFrame(seeded.db, {
        sessionId: SESSION,
        direction: 'tail',
        limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
      }).result
      expect(coldTail.ok).toBe(true)
      if (coldTail.ok) {
        expect(coldTail.page.items).toHaveLength(AGENT_SESSION_INITIAL_HISTORY_LIMIT)
      }
    } finally {
      seeded.close()
    }
  })

  it('preserves cursor_compacted reset (dropping stale liveContextUsage) while snapshotting retained large gaps', async () => {
    const seeded = buildWorkHeavyJournal(20, 20)
    try {
      const retained = await measureReveal(seeded, 300, { seedLiveContextUsage: true })
      expect(retained).toMatchObject({
        historyReads: 1,
        eventReads: 0,
        framesEmitted: 1,
        frameType: 'snapshot',
        resetReason: undefined,
        reachedHead: true,
        liveContextUsagePreserved: true
      })

      // Compact past the subscriber cursor (headSequence - 300) in the same epoch.
      seeded.db
        .prepare(`UPDATE journal_chat_state SET retained_sequence=? WHERE session_id=?`)
        .run(seeded.headSequence - 200, SESSION)

      const compacted = await measureReveal(seeded, 300, { seedLiveContextUsage: true })
      expect(compacted).toMatchObject({
        historyReads: 1,
        eventReads: 0,
        framesEmitted: 1,
        frameType: 'reset',
        resetReason: 'cursor_compacted',
        reachedHead: true,
        liveContextUsagePreserved: false
      })
    } finally {
      seeded.close()
    }
  })
})

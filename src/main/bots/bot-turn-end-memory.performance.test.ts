// Perf contract for STA-29889 (#68487): a turn end on a bot with many launched peer chats must
// not fan out O(N) journal worker reads (`turnRanSince` / `sourcesAfter`), whether peers settled,
// never ended a turn, or are running concurrently.
import { describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { parseBotMemoryFacts } from '../../shared/bot-memory-lines'
import { runJournalTransaction } from '../native-chat/agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../native-chat/agent-session-journal/items/journal-domain-current-item'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../native-chat/agent-session-journal/chat-reads/journal-sql-database-read'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { botChatJournal } from './bot-chat-reads'
import { asker, bot, edits, said } from './bot-memory-provenance.test-fixture'

const DANA = 'Slack, Dana <https://app.slack.com/client/T1/C1>'
const PEER_COUNT = 198

function withSqliteBot(initialMemory: string) {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const seqBySession = new Map<string, number>()
  const ensureSession = (sessionId: string) => {
    if (!seqBySession.has(sessionId)) {
      db.prepare(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES(?,'workspace','epoch',0,1)`
      ).run(sessionId)
      seqBySession.set(sessionId, 0)
    }
  }
  const writeItems = (sessionId: string, bodies: readonly AgentJournalItemBody[]) => {
    ensureSession(sessionId)
    runJournalTransaction(db, () => {
      let seq = seqBySession.get(sessionId) ?? 0
      for (const body of bodies) {
        seq += 1
        writeJournalDomainCurrentItem(
          db,
          { sessionId, epoch: 'epoch' },
          {
            item: {
              itemId: `${sessionId}-${seq}`,
              revision: 1,
              sequence: seq,
              observedAt: 1,
              body,
              turnScope: { kind: 'thread' }
            },
            hidden: false,
            ownerFence: 1
          }
        )
      }
      seqBySession.set(sessionId, seq)
      db.prepare('UPDATE journal_chat_state SET last_sequence=? WHERE session_id=?').run(
        seq,
        sessionId
      )
    })
  }

  const workerCounts = {
    turnsRanSinceBatch: 0,
    sourcesAfterBatch: 0,
    ownSourcesAfter: 0,
    perSessionTurnReads: 0,
    latestTurn: 0
  }
  let lastTurnBatchSize = 0
  const chats = botChatJournal(
    async (sessionId) => ({
      botMemorySources: async () => {
        workerCounts.ownSourcesAfter += 1
        return { places: [], urls: [] }
      },
      turnRanSince: async () => {
        workerCounts.perSessionTurnReads += 1
        return false
      },
      operationWindow: async (anchors) => {
        workerCounts.latestTurn += 1
        return readJournalDomainOperationWindow(
          new JournalSqlScope(db, sessionId, 'epoch'),
          anchors
        )
      }
    }),
    () => ({
      database: async (operation) => {
        if (operation.kind === 'turns-ran-since') {
          workerCounts.turnsRanSinceBatch += 1
          lastTurnBatchSize = operation.sessionIds.length
        } else if (operation.kind === 'bot-memory-sources-batch') {
          workerCounts.sourcesAfterBatch += 1
        }
        return readJournalSqlDatabase(db, operation)
      }
    })
  )

  const state = bot(initialMemory, undefined, { chats })
  return {
    ...state,
    ensureSession,
    writeItems,
    workerCounts,
    lastTurnBatchSize: () => lastTurnBatchSize,
    resetWorkerCounts: () => {
      workerCounts.turnsRanSinceBatch = 0
      workerCounts.sourcesAfterBatch = 0
      workerCounts.ownSourcesAfter = 0
      workerCounts.perSessionTurnReads = 0
      workerCounts.latestTurn = 0
      lastTurnBatchSize = 0
    },
    close: () => db.close()
  }
}

describe('STA-29889: bot turn-end peer journal reads stay O(1) worker requests', () => {
  it('text-only turn end with 200 launched chats skips 198 settled idle peers', async () => {
    const state = bot('')
    for (let i = 0; i < PEER_COUNT; i += 1) {
      const idle = state.conversation(`idle-${i}`)
      await idle.started()
      await idle.ended(said('earlier'), {
        kind: 'turn',
        turnId: `idle-t-${i}`,
        state: 'completed',
        requestedAt: 100 + i,
        completedAt: 150 + i
      })
    }
    const chat = state.conversation('chat')
    const slack = state.conversation('slack')
    await Promise.all([chat.started(), slack.started()])

    slack.running([
      said('remember X', asker('Dana')),
      { kind: 'turn', turnId: 'slack-t1', state: 'running', requestedAt: 1_000 },
      edits('- X')
    ])
    state.write('- X\n')
    state.resetCounts()

    await chat.ended(said('hi'), {
      kind: 'turn',
      turnId: 'chat-t1',
      state: 'completed',
      requestedAt: 1_005,
      completedAt: 1_010
    })

    // Only the single active overlapping peer (`slack`) is queried (plus 1 own `sourcesAfter` on
    // `chat`'s first turn end), never the 198 settled idle peers.
    expect(state.counts).toEqual({
      turnsRanSince: 1,
      peersChecked: 1,
      sourcesAfter: 1,
      sourcesAfterMany: 1,
      latestTurn: 1
    })
    expect(parseBotMemoryFacts(state.read()).map(({ text, source }) => [text, source])).toEqual([
      ['X', DANA]
    ])
    expect((await state.history()).map((row) => row.by)).toEqual([
      { kind: 'chat', sessionId: 'slack', source: DANA }
    ])
    await slack.ended({
      kind: 'turn',
      turnId: 'slack-t1',
      state: 'completed',
      requestedAt: 1_000,
      completedAt: 1_020
    })
    expect(await slack.started()).toBeNull()
    expect(await chat.started()).toContain('X')
  })

  it('text-only turn end with 200 launched-but-never-ended peers uses 1 batch read per question', async () => {
    const state = withSqliteBot('')
    try {
      for (let i = 0; i < PEER_COUNT; i += 1) {
        const id = `launched-${i}`
        state.ensureSession(id)
        state.conversation(id)
      }
      state.ensureSession('chat')
      const chat = state.conversation('chat')
      const slack = state.conversation('slack')
      await Promise.all([chat.started(), slack.started()])

      const slackRows: AgentJournalItemBody[] = [
        said('remember X', asker('Dana')),
        { kind: 'turn', turnId: 'slack-t1', state: 'running', requestedAt: 1_000 },
        edits('- X')
      ]
      state.writeItems('slack', slackRows)
      slack.running(slackRows)
      state.write('- X\n')
      state.resetWorkerCounts()

      await chat.ended(said('hi'), {
        kind: 'turn',
        turnId: 'chat-t1',
        state: 'completed',
        requestedAt: 1_005,
        completedAt: 1_010
      })

      expect(state.workerCounts).toEqual({
        turnsRanSinceBatch: 1,
        sourcesAfterBatch: 1,
        ownSourcesAfter: 1,
        perSessionTurnReads: 0,
        latestTurn: 1
      })
      expect(parseBotMemoryFacts(state.read()).map(({ text, source }) => [text, source])).toEqual([
        ['X', DANA]
      ])
      expect((await state.history()).map((row) => row.by)).toEqual([
        { kind: 'chat', sessionId: 'slack', source: DANA }
      ])
    } finally {
      state.close()
    }
  })

  it('text-only turn end with 200 concurrently running peers stays bounded to 1 batch read each and 0 latestTurn reads', async () => {
    const state = withSqliteBot('')
    try {
      for (let i = 0; i < PEER_COUNT; i += 1) {
        const id = `busy-${i}`
        const peer = state.conversation(id)
        await peer.started()
        const rows: AgentJournalItemBody[] = [
          { kind: 'turn', turnId: `busy-t-${i}`, state: 'running', requestedAt: 1_000 }
        ]
        state.writeItems(id, rows)
        peer.running(rows)
      }
      state.ensureSession('chat')
      const chat = state.conversation('chat')
      await chat.started()
      state.write('- X\n')
      state.resetWorkerCounts()

      await chat.ended(said('hi'), {
        kind: 'turn',
        turnId: 'chat-t1',
        state: 'completed',
        requestedAt: 1_005,
        completedAt: 1_010
      })

      expect(state.workerCounts).toEqual({
        turnsRanSinceBatch: 1,
        sourcesAfterBatch: 1,
        ownSourcesAfter: 1,
        perSessionTurnReads: 0,
        latestTurn: 0
      })
      expect((await state.history()).map((row) => row.by)).toEqual([
        { kind: 'chat', sessionId: '', source: null }
      ])
    } finally {
      state.close()
    }
  })

  it('text-only turn end with 200 settled idle peers only passes the 1 active peer into SQL', async () => {
    const state = withSqliteBot('')
    try {
      for (let i = 0; i < PEER_COUNT; i += 1) {
        const id = `idle-${i}`
        state.ensureSession(id)
        const idle = state.conversation(id)
        await idle.started()
        await idle.ended(said('earlier'), {
          kind: 'turn',
          turnId: `idle-t-${i}`,
          state: 'completed',
          requestedAt: 100 + i,
          completedAt: 150 + i
        })
      }
      state.ensureSession('chat')
      const chat = state.conversation('chat')
      const slack = state.conversation('slack')
      await Promise.all([chat.started(), slack.started()])
      const slackRows: AgentJournalItemBody[] = [
        said('remember X', asker('Dana')),
        { kind: 'turn', turnId: 'slack-t1', state: 'running', requestedAt: 1_000 },
        edits('- X')
      ]
      state.writeItems('slack', slackRows)
      slack.running(slackRows)
      state.write('- X\n')
      state.resetWorkerCounts()

      await chat.ended(said('hi'), {
        kind: 'turn',
        turnId: 'chat-t1',
        state: 'completed',
        requestedAt: 1_005,
        completedAt: 1_010
      })

      expect(state.workerCounts).toEqual({
        turnsRanSinceBatch: 1,
        sourcesAfterBatch: 1,
        ownSourcesAfter: 1,
        perSessionTurnReads: 0,
        latestTurn: 1
      })
      expect(state.lastTurnBatchSize()).toBe(1)
    } finally {
      state.close()
    }
  })

  it('tool-using turn end without memory or topic changes does zero peer journal reads', async () => {
    const state = withSqliteBot('- existing\n')
    try {
      for (let i = 0; i < PEER_COUNT; i += 1) {
        const id = `peer-${i}`
        state.ensureSession(id)
        state.conversation(id)
      }
      state.ensureSession('chat')
      const chat = state.conversation('chat')
      await chat.started()
      state.resetWorkerCounts()

      await chat.ended(
        said('check file'),
        {
          kind: 'tool-call',
          name: 'Read',
          input: { file_path: 'notes.md' },
          state: 'completed'
        },
        {
          kind: 'turn',
          turnId: 'chat-read-1',
          state: 'completed',
          requestedAt: 1_000,
          completedAt: 1_010
        }
      )

      expect(state.workerCounts).toEqual({
        turnsRanSinceBatch: 0,
        sourcesAfterBatch: 0,
        ownSourcesAfter: 0,
        perSessionTurnReads: 0,
        latestTurn: 0
      })
    } finally {
      state.close()
    }
  })
})

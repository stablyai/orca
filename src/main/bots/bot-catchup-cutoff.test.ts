import { describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { MAX_CATCHUP_LINEAGE_DEPTH, readBotCatchUpCutoff } from './bot-catchup-cutoff'

const HOME_1 = '11111111-1111-4111-8111-111111111111'
const HOME_2 = '22222222-2222-4222-8222-222222222222'
const OTHER_CHAT = '33333333-3333-4333-8333-333333333333'
const EPOCH = 'epoch-1'

type SeedAttempt = {
  sessionId: string
  messageId: string
  ordinal: number
  submittedAt: number
  acceptedSequence: number | null
  dispatchState: 'pending' | 'accepted' | 'rejected'
  admittedPersonal: boolean
  steerTurnItemId?: string | null
}

function seedJournal(attempts: readonly SeedAttempt[]): Database.Database {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const sessions = [...new Set(attempts.map((a) => a.sessionId))]
  const insertChat = db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES(?, 'ws-1', ?, 100, 1)`
  )
  for (const sessionId of sessions) {
    insertChat.run(sessionId, EPOCH)
  }
  const insertAttempt = db.prepare(
    `INSERT INTO journal_submission_attempts(
      session_id, epoch, message_id, attempt_sequence, attempt_index, current,
      item_id, ordinal, submitted_at, accepted_sequence, fingerprint, dispatch_state,
      admitted_personal, steer_turn_item_id, payload_json
    ) VALUES(?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'fp', ?, ?, ?, '{}')`
  )
  for (const a of attempts) {
    insertAttempt.run(
      a.sessionId,
      EPOCH,
      a.messageId,
      a.ordinal + 1,
      `sub:${a.messageId}`,
      a.ordinal,
      a.submittedAt,
      a.acceptedSequence,
      a.dispatchState,
      Number(a.admittedPersonal),
      a.steerTurnItemId ?? null
    )
  }
  return db
}

function journalPointReader(db: Database.Database) {
  return async (sessionId: string, limit: number): Promise<readonly number[]> => {
    const result = readJournalSqlPoint(db, {
      sessionId,
      operation: { kind: 'recent-personal-input-times', limit }
    })
    return result.kind === 'recent-personal-input-times' ? result.times : []
  }
}

function recordView(
  sessionId: string,
  clearedTo: string | null = null
): AgentSessionConversationView {
  const view = {
    sessionId,
    location: { kind: 'folder', folderWorkspaceId: 'bot-home' },
    providerHandleChain: [],
    updatedAt: 1_000,
    ...(clearedTo
      ? {
          conversationCommand: {
            command: 'clear' as const,
            phase: 'committed' as const,
            replacementSessionId: clearedTo
          }
        }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields botHomeLineage reads.
  return view as unknown as AgentSessionConversationView
}

describe('readBotCatchUpCutoff', () => {
  it('excludes mail, unaccepted sends, steered follow-ups, and the current Home request', async () => {
    const db = seedJournal([
      {
        sessionId: HOME_1,
        messageId: 'm1',
        ordinal: 1,
        submittedAt: 1_000,
        acceptedSequence: 10,
        dispatchState: 'accepted',
        admittedPersonal: true
      },
      {
        sessionId: HOME_1,
        messageId: 'mail-1',
        ordinal: 2,
        submittedAt: 2_000,
        acceptedSequence: 20,
        dispatchState: 'accepted',
        admittedPersonal: false
      },
      {
        sessionId: HOME_1,
        messageId: 'rejected-owner',
        ordinal: 3,
        submittedAt: 2_500,
        acceptedSequence: 25,
        dispatchState: 'rejected',
        admittedPersonal: true
      },
      {
        sessionId: HOME_1,
        messageId: 'current-catchup',
        ordinal: 4,
        submittedAt: 3_000,
        acceptedSequence: 30,
        dispatchState: 'accepted',
        admittedPersonal: true
      },
      {
        sessionId: HOME_1,
        messageId: 'steered-followup',
        ordinal: 5,
        submittedAt: 3_100,
        acceptedSequence: 31,
        dispatchState: 'accepted',
        admittedPersonal: true,
        steerTurnItemId: 'turn-30'
      },
      {
        sessionId: HOME_1,
        messageId: 'queued-later',
        ordinal: 6,
        submittedAt: 3_500,
        acceptedSequence: null,
        dispatchState: 'pending',
        admittedPersonal: true
      }
    ])
    try {
      const fromHome = await readBotCatchUpCutoff(
        { chatSessionId: HOME_1 },
        {
          store: null,
          callerSessionId: HOME_1,
          recentPersonalInputTimes: journalPointReader(db)
        }
      )
      expect(fromHome).toEqual({ cutoffAt: 1_000 })

      const fromOutside = await readBotCatchUpCutoff(
        { chatSessionId: HOME_1 },
        {
          store: null,
          callerSessionId: OTHER_CHAT,
          recentPersonalInputTimes: journalPointReader(db)
        }
      )
      expect(fromOutside).toEqual({ cutoffAt: 3_000 })

      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT submitted_at FROM journal_submission_attempts
          INDEXED BY journal_submission_person_acceptance
          WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND accepted_sequence IS NOT NULL
            AND admitted_personal=1 AND current=1 AND steer_turn_item_id IS NULL
          ORDER BY accepted_sequence DESC LIMIT ?`
        )
        .all(HOME_1, EPOCH, 2)
      expect(plan.map((row) => String(row.detail)).join(' ')).toContain(
        'journal_submission_person_acceptance'
      )
    } finally {
      db.close()
    }
  })

  it('walks back across a /clear in the Home lineage', async () => {
    const db = seedJournal([
      {
        sessionId: HOME_1,
        messageId: 'prior-owner',
        ordinal: 1,
        submittedAt: 5_000,
        acceptedSequence: 10,
        dispatchState: 'accepted',
        admittedPersonal: true
      },
      {
        sessionId: HOME_1,
        messageId: 'mail-after',
        ordinal: 2,
        submittedAt: 6_000,
        acceptedSequence: 20,
        dispatchState: 'accepted',
        admittedPersonal: false
      },
      {
        sessionId: HOME_2,
        messageId: 'current-catchup',
        ordinal: 1,
        submittedAt: 7_000,
        acceptedSequence: 10,
        dispatchState: 'accepted',
        admittedPersonal: true
      }
    ])
    const records = new Map<string, AgentSessionConversationView>([
      [HOME_1, recordView(HOME_1, HOME_2)],
      [HOME_2, recordView(HOME_2)]
    ])
    try {
      const cutoff = await readBotCatchUpCutoff(
        { chatSessionId: HOME_2 },
        {
          store: {
            getRecord: (id) => records.get(id) ?? null,
            listRecords: () => [...records.values()]
          },
          callerSessionId: HOME_2,
          recentPersonalInputTimes: journalPointReader(db)
        }
      )
      expect(cutoff).toEqual({ cutoffAt: 5_000 })
    } finally {
      db.close()
    }
  })

  it('bounds the lineage walk so long /clear chains do not cold-open every session', async () => {
    const chain = Array.from(
      { length: MAX_CATCHUP_LINEAGE_DEPTH + 5 },
      (_, idx) => `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`
    )
    const records = new Map<string, AgentSessionConversationView>(
      chain.map((id, idx) => [id, recordView(id, chain[idx + 1] ?? null)])
    )
    const visited: string[] = []
    const cutoff = await readBotCatchUpCutoff(
      { chatSessionId: chain.at(-1)! },
      {
        store: {
          getRecord: (id) => records.get(id) ?? null,
          listRecords: () => [...records.values()]
        },
        callerSessionId: chain.at(-1)!,
        recentPersonalInputTimes: async (sessionId) => {
          visited.push(sessionId)
          return []
        }
      }
    )
    expect(cutoff).toEqual({ cutoffAt: null })
    expect(visited).toHaveLength(MAX_CATCHUP_LINEAGE_DEPTH)
  })

  it('returns null cutoff when there is no prior owner message', async () => {
    const db = seedJournal([
      {
        sessionId: HOME_1,
        messageId: 'mail-only',
        ordinal: 1,
        submittedAt: 1_000,
        acceptedSequence: 10,
        dispatchState: 'accepted',
        admittedPersonal: false
      },
      {
        sessionId: HOME_1,
        messageId: 'first-owner-catchup',
        ordinal: 2,
        submittedAt: 2_000,
        acceptedSequence: 20,
        dispatchState: 'accepted',
        admittedPersonal: true
      }
    ])
    try {
      const cutoff = await readBotCatchUpCutoff(
        { chatSessionId: HOME_1 },
        {
          store: null,
          callerSessionId: HOME_1,
          recentPersonalInputTimes: journalPointReader(db)
        }
      )
      expect(cutoff).toEqual({ cutoffAt: null })
    } finally {
      db.close()
    }
  })

  it('marks cutoff unavailable when the journal read fails', async () => {
    const cutoff = await readBotCatchUpCutoff(
      { chatSessionId: HOME_1 },
      {
        store: null,
        callerSessionId: HOME_1,
        recentPersonalInputTimes: async () => {
          throw new Error('journal offline')
        }
      }
    )
    expect(cutoff).toEqual({ cutoffAt: null, unavailable: true })
  })
})

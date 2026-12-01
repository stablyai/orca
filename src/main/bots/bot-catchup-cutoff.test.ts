import { describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { readBotCatchUpCutoff } from './bot-catchup-cutoff'

const HOME_1 = '11111111-1111-4111-8111-111111111111'
const HOME_2 = '22222222-2222-4222-8222-222222222222'
const EPOCH = 'epoch-1'

type SeedAttempt = {
  sessionId: string
  messageId: string
  ordinal: number
  submittedAt: number
  acceptedSequence: number | null
  dispatchState: 'pending' | 'accepted' | 'rejected'
  admittedPersonal: boolean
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
      admitted_personal, payload_json
    ) VALUES(?, ?, ?, ?, 0, 1, ?, ?, ?, ?, 'fp', ?, ?, '{}')`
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
      Number(a.admittedPersonal)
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
  it('excludes mail, unaccepted sends, and the current request', async () => {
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
        messageId: 'queued-later',
        ordinal: 5,
        submittedAt: 3_500,
        acceptedSequence: null,
        dispatchState: 'pending',
        admittedPersonal: true
      }
    ])
    try {
      const cutoff = await readBotCatchUpCutoff(
        { chatSessionId: HOME_1 },
        { store: null, recentPersonalInputTimes: journalPointReader(db) }
      )
      expect(cutoff).toEqual({ cutoffAt: 1_000 })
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
          recentPersonalInputTimes: journalPointReader(db)
        }
      )
      expect(cutoff).toEqual({ cutoffAt: 5_000 })
    } finally {
      db.close()
    }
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
        { store: null, recentPersonalInputTimes: journalPointReader(db) }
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
        recentPersonalInputTimes: async () => {
          throw new Error('journal offline')
        }
      }
    )
    expect(cutoff).toEqual({ cutoffAt: null, unavailable: true })
  })
})

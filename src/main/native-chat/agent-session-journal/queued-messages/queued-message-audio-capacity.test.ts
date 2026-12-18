import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { AgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { MAX_AUDIO_DATA_URL_BYTES } from '../../../../shared/native-chat/media/native-chat-audio'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { admitJournalQueueBatch } from '../journal-domain-queue-batch'
import { readJournalDomainLiveQueueRows } from '../journal-domain-queue-reads'
import { insertJournalDomainQueueRow } from '../journal-domain-queue-rows'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { queueBatchRevision } from './queued-message-pause'
import {
  publishedQueuedBodyBytes,
  queuedSendBytesRefusal,
  QUEUED_MESSAGES_PUBLISHED_MAX_BYTES
} from './queued-message-published-bytes'

const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) {
    cleanup.pop()?.()
  }
})

it('returns an admitted recording even when new audio would exceed the queue budget', () => {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'audio' as const, dataUrl: 'data:audio/wav;base64,AAAA' }]
  }
  const rows = [
    {
      body: JSON.stringify({
        ...body,
        blocks: [{ type: 'audio', dataUrl: 'a'.repeat(MAX_AUDIO_DATA_URL_BYTES) }]
      })
    }
  ]
  expect(queuedSendBytesRefusal(rows, body, true)).not.toBeNull()
  expect(queuedSendBytesRefusal(rows, body, true, 'return')).toBeNull()
  const text = 'x'.repeat(QUEUED_MESSAGES_PUBLISHED_MAX_BYTES)
  const full = [{ body: JSON.stringify({ ...body, blocks: [{ type: 'text', text }] }) }]
  expect(queuedSendBytesRefusal(full, body, true, 'return')).not.toBeNull()
})

it('refuses a multi-run queue batch that would crowd out an unrecovered audio recording', () => {
  const db = new Database(':memory:')
  cleanup.push(() => db.close())
  migrateJournalDomainSchema(db)
  const record = agentSessionRecordFixture({
    sessionId: 'audio-chat-1',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/work/.codex' },
    createdAt: 1_000,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo::/workspaces/repo/main',
      workspaceKind: 'git-worktree'
    }
  })
  db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
    record.sessionId,
    JSON.stringify(encodeAgentSessionRecord(record))
  )
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_activity_at)
     VALUES(?,?,?,?)`
  ).run(record.sessionId, record.location.workspaceId, 'ep', 1_000)
  const target = { sessionId: record.sessionId, epoch: 'ep', ownerToken: 'tok' }
  const textBody = (text: string) => ({
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  })
  const audioBody = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'audio' as const, dataUrl: 'data:audio/wav;base64,AAAA' }]
  }
  const audioPlaceholderBytes = publishedQueuedBodyBytes(audioBody)
  db.prepare(`INSERT INTO journal_submission_attempts
    (session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
     submitted_at,fingerprint,dispatch_state,recovered,admission_body_json,payload_json)
    VALUES (?,'ep','mic',1,0,1,'item',1,1,'fp','unknown',0,?,?)`).run(
    record.sessionId,
    JSON.stringify(audioBody),
    JSON.stringify({
      dispatch: {
        state: 'unknown',
        reason: 'host_restarted_before_acknowledgement',
        at: 1_000
      }
    })
  )
  const cardBase = {
    state: 'waiting' as const,
    queuedAt: { epoch: 'ep', sequence: 0 },
    deliveryMode: 'queue' as const,
    unattended: false,
    holdReason: null,
    returnedReason: null,
    returnedRejection: null,
    consumedAs: null
  }
  const emptyTextBytes = publishedQueuedBodyBytes(textBody(''))
  const chunkTextLen = 200 * 1024
  const messageIds = ['c1']
  insertJournalDomainQueueRow(db, target, {
    ...cardBase,
    messageId: 'c1',
    position: 1,
    body: textBody('first'),
    fingerprint: 'fp1'
  })
  let laterBytes = 0
  let position = 2
  while (QUEUED_MESSAGES_PUBLISHED_MAX_BYTES - laterBytes > chunkTextLen + emptyTextBytes) {
    const id = `later-${position}`
    const body = textBody('x'.repeat(chunkTextLen))
    insertJournalDomainQueueRow(db, target, {
      ...cardBase,
      messageId: id,
      position,
      body,
      fingerprint: `fp-${id}`,
      targetSelection: { agent: position % 2 === 0 ? 'claude' : 'codex' }
    })
    messageIds.push(id)
    laterBytes += publishedQueuedBodyBytes(body)
    position += 1
  }
  const tailTextLen =
    QUEUED_MESSAGES_PUBLISHED_MAX_BYTES -
    laterBytes -
    emptyTextBytes -
    Math.floor(audioPlaceholderBytes / 2)
  insertJournalDomainQueueRow(db, target, {
    ...cardBase,
    messageId: 'tail',
    position,
    body: textBody('b'.repeat(tailTextLen)),
    fingerprint: 'fp-tail',
    targetSelection: { agent: position % 2 === 0 ? 'claude' : 'codex' }
  })
  messageIds.push('tail')
  const liveCards = readJournalDomainLiveQueueRows(db, target).map(({ card, revision }) => ({
    ...card,
    rowRevision: revision
  }))
  const revision = queueBatchRevision(target.epoch, liveCards, [])
  const admit = (clientMessageId: string) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = admitJournalQueueBatch(
        db,
        target,
        {
          kind: 'queue-batch',
          batch: { revision, messageIds },
          clientMessageId,
          fence: 1,
          picksApply: true
        },
        {
          identity: {
            sessionId: record.sessionId,
            workspaceId: record.location.workspaceId,
            hostId: record.location.executionHostId,
            agent: 'codex',
            providerHandle: null
          },
          send: {
            handle: 'tok',
            record: null,
            child: null,
            handingOver: [],
            continuingUnadmitted: [],
            finalizing: [],
            openedThrough: { epoch: 'ep', sequence: 0 },
            operationalRevision: 0
          }
        },
        2_000
      )
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  let refused: unknown
  try {
    admit('batch-refused')
  } catch (error) {
    refused = error
  }
  expect(refused).toBeInstanceOf(AgentSessionRefusalError)
  expect((refused as AgentSessionRefusalError).refusal.message).toBe(QUEUE_BATCH_BLOCK_COPY.limits)
  db.exec('UPDATE journal_submission_attempts SET recovered=1')
  expect(admit('batch-allowed').rows).toHaveLength(1)
})

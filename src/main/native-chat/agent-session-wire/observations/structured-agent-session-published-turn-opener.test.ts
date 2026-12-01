import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalTurnLifecycleState
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from '../../agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../../agent-session-journal/journal-domain-current-item'
import { migrateJournalDomainSchema } from '../../agent-session-journal/journal-domain-schema'
import type { JournalWorkAuthority } from '../../agent-session-journal/journal-observer-read'
import { readJournalSqlObserver } from '../../agent-session-journal/journal-sql-observer-read'
import { JournalSqlScope } from '../../agent-session-journal/journal-sql-scope'
import { JournalSqlStatusContext } from '../../agent-session-journal/journal-sql-status-context'
import { publishedChatWork, publishTurnWork } from './structured-agent-session-status-feed-deps'

const target = { sessionId: 'chat', epoch: 'epoch' }
const openerId = agentJournalSubmissionKey('submission')
const providerOpenerId = agentJournalItemKey({
  provider: 'claude',
  sessionId: 'thread',
  uuid: 'opener'
})
const opener: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [],
  origin: 'connector'
}

let db: Database.Database
afterEach(() => db?.close())

function observe(turnState: AgentJournalTurnLifecycleState, authority: JournalWorkAuthority) {
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',12,6)`)
  runJournalTransaction(db, () => {
    writeJournalDomainCurrentItem(db, target, {
      item: { itemId: openerId, body: opener, revision: 0, sequence: 8, observedAt: 8 },
      hidden: false,
      ownerFence: 4
    })
    db.prepare(`INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id)
      VALUES(?,?,?,?)`).run(target.sessionId, target.epoch, providerOpenerId, openerId)
    writeJournalDomainCurrentItem(db, target, {
      item: {
        itemId: 'turn',
        body: { kind: 'turn', turnId: 'turn', state: turnState, userItemId: providerOpenerId },
        revision: 0,
        sequence: 11,
        observedAt: 11
      },
      hidden: false,
      ownerFence: 4
    })
  })
  return readJournalSqlObserver(
    new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
    {
      authority,
      start: 0,
      firstInputSubmissionKey: null
    }
  )
}

function authority(fence: number): JournalWorkAuthority {
  return {
    handle: 'journal',
    record: {
      currentFence: fence,
      ownerObservation: { claimStatus: 'live', unreconciled: false, handoffStage: null }
    },
    child: { fence },
    handingOver: [],
    continuingUnadmitted: [],
    finalizing: [],
    openedThrough: { epoch: 'epoch', sequence: 0 },
    reopenFloor: null,
    stop: null,
    stopRevision: 0,
    operationalRevision: 0
  }
}

it('retires the handover opener when its first published frame sees a settled Claude alias', () => {
  const pending = { itemId: openerId, fence: 4, afterSequence: 9, body: opener }
  const session = {
    child: { fence: 4, phase: 'ready' as const, generation: null },
    unpublishedTurnOpener: pending
  }
  const { work } = observe('completed', {
    ...authority(4),
    unpublishedTurnOpener: { itemId: openerId, afterSequence: 9 }
  })
  expect(work.latestTurn?.turn.userItemId).toBe(providerOpenerId)
  expect(work.activeTurnOpener).toBeNull()
  const publication = publishTurnWork(session, work, 4)
  expect(
    publishedChatWork(() => session, new Map([['chat', publication]]))('chat', 'dispatch-opener')
  ).toBeUndefined()
})

it('reads a kept writer’s opener when its current child has a newer fence than the running turn', () => {
  const session = { child: { fence: 6, phase: 'ready' as const, generation: null } }
  const frame = observe('running', { ...authority(6), replaced: { fence: 5, kept: true } })
  expect(frame.work.liveFence).toBe(4)
  const publication = publishTurnWork(session, frame.work, frame.authority.child?.fence)
  const read = publishedChatWork(() => session, new Map([['chat', publication]]))
  expect(read('chat', 'dispatch-opener')).toMatchObject({ kind: 'message', origin: 'connector' })
  session.child.fence = 7
  expect(read('chat', 'dispatch-opener')).toBeUndefined()
})

// Bound folded mail cards (pointer and whole) must validate per-member conversation routing without
// repeating provenance or lineage database reads per member (50->100 provenance, 1->51 lineage).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import {
  structuredMailBatchMessage,
  structuredMailPointerBatchMessage
} from './structured-mail-batch'
import { admitStructuredMailBatch } from '../structured-pointer/structured-mail-card-batch'
import { resendStructuredMailCards } from '../structured-pointer/structured-mail-card-resend'
import { StructuredMailAuthority } from './structured-mail-custody'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const COORDINATOR = `orca_session_id:${SESSION}`

describe('folded mail conversation-routing performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  const boundPlace = (from: AgentMessageSource): ChatMailPlace => ({
    place: 'Slack #ops',
    answersThere: isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
  })

  function seedRun(count: number, mixed: boolean) {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const run = db.createRun({
      objective: 'batch perf',
      coordinatorHandle: COORDINATOR,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION
    })
    const mailboxHandle = `run:${run.id}`
    const connectorTask = db.createTask({ runId: run.id, spec: 'connector work' })
    const connectorDispatch = db.createDispatchContext({
      taskId: connectorTask.id,
      assigneeHandle: 'term_connector_worker',
      creator: { kind: 'terminal', handle: COORDINATOR, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const orcaDispatch = mixed
      ? db.createDispatchContext({
          taskId: db.createTask({ runId: run.id, spec: 'orca work' }).id,
          assigneeHandle: 'term_orca_worker',
          creator: { kind: 'terminal', handle: COORDINATOR },
          maxDepth: Number.MAX_SAFE_INTEGER
        })
      : null
    const messages = Array.from({ length: count }, (_, index) => {
      const useOrca = mixed && index > 0
      return db.insertMessage({
        runId: run.id,
        from: useOrca ? 'term_orca_worker' : 'term_connector_worker',
        to: mailboxHandle,
        subject: `report ${index}`,
        body: `body ${index}`,
        type: 'escalation',
        senderDispatchId: useOrca ? orcaDispatch!.id : connectorDispatch.id
      })
    })
    return { db, mailboxHandle, messages }
  }

  it.each([5, 50])(
    'homogeneous bound pointer and whole batches of %i messages resolve provenance once per message and lineage once',
    (count) => {
      const { db, mailboxHandle, messages } = seedRun(count, false)
      const prepare = vi.spyOn(db.db, 'prepare')
      const getRun = vi.spyOn(db, 'getRun')

      const pointer = structuredMailPointerBatchMessage({
        db,
        mailboxHandle,
        dispatchId: null,
        members: messages,
        cliCommand: 'orca',
        senderSnapshot: () => ({ name: 'worker', agent: null }),
        sessionId: SESSION,
        conversationPlace: boundPlace
      })
      expect(pointer).not.toBeNull()
      expect(isConversationReport(pointer!)).toBe(true)
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(1)

      prepare.mockClear()
      getRun.mockClear()

      const whole = structuredMailBatchMessage({
        db,
        mailboxHandle,
        dispatchId: null,
        members: messages.map((message) => ({ message, followUp: undefined })),
        cliCommand: 'orca',
        senderSnapshot: () => ({ name: 'worker', agent: null }),
        sessionId: SESSION,
        conversationPlace: boundPlace
      })
      expect(whole).not.toBeNull()
      expect(isConversationReport(whole!)).toBe(true)
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(1)
    }
  )

  it.each([5, 50])(
    'mixed-audience bound and unbound pointer batches of %i messages resolve provenance once per message',
    (count) => {
      const { db, mailboxHandle, messages } = seedRun(count, true)
      const prepare = vi.spyOn(db.db, 'prepare')
      const getRun = vi.spyOn(db, 'getRun')

      const mixed = structuredMailPointerBatchMessage({
        db,
        mailboxHandle,
        dispatchId: null,
        members: messages,
        cliCommand: 'orca',
        senderSnapshot: () => ({ name: 'worker', agent: null }),
        sessionId: SESSION,
        conversationPlace: boundPlace
      })
      expect(mixed).toBeNull()
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(2)

      prepare.mockClear()
      getRun.mockClear()

      const unbound = structuredMailPointerBatchMessage({
        db,
        mailboxHandle,
        dispatchId: null,
        members: messages,
        cliCommand: 'orca',
        senderSnapshot: () => ({ name: 'worker', agent: null }),
        sessionId: SESSION,
        conversationPlace: () => null
      })
      expect(unbound).not.toBeNull()
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(2)
    }
  )

  it.each([
    [5, 'chat', 2],
    [50, 'chat', 2],
    [5, 'terminal', 3],
    [50, 'terminal', 3]
  ] as const)(
    'bound pointer batch of %i distinct-timestamp messages from one unchanged %s Run keeps Run (%i) and snapshot (1) lookups constant',
    (count, coordinatorKind, expectedRunReads) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const senderRun = db.createRun({
        objective: 'peer run',
        coordinatorHandle: coordinatorKind === 'terminal' ? 'term_peer_coordinator' : null,
        coordinatorPaneKey: null,
        ...(coordinatorKind === 'chat'
          ? { coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-000000000002') }
          : {})
      })
      const mailboxHandle = COORDINATOR
      const messages = Array.from({ length: count }, (_, index) => {
        const message = db.insertMessage({
          from: `run:${senderRun.id}`,
          to: mailboxHandle,
          subject: `update ${index}`,
          body: `body ${index}`,
          type: 'status'
        })
        const createdAt = `2099-01-01 00:00:${String(index).padStart(2, '0')}`
        db.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(createdAt, message.id)
        return db.getMessageById(message.id)!
      })
      const prepare = vi.spyOn(db.db, 'prepare')
      const getRun = vi.spyOn(db, 'getRun')
      const senderSnapshot = vi.fn(() => ({ name: 'peer', agent: null }))

      const pointer = structuredMailPointerBatchMessage({
        db,
        mailboxHandle,
        dispatchId: null,
        members: messages,
        cliCommand: 'orca',
        senderSnapshot,
        sessionId: SESSION,
        conversationPlace: boundPlace
      })
      expect(pointer).not.toBeNull()
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(expectedRunReads)
      expect(senderSnapshot).toHaveBeenCalledTimes(1)
    }
  )

  it.each([5, 50])(
    'mixed-audience already-offered pointer split in admitStructuredMailBatch reads provenance once per message (%i)',
    async (count) => {
      const { db, mailboxHandle, messages } = seedRun(count, true)
      for (const [index, message] of messages.entries()) {
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(`op-prior-${index}`, message.id)
      }
      const offered = messages.map((message) => db.getMessageById(message.id)!)
      const sent: AgentJournalMessageItem[] = []
      const authority = new StructuredMailAuthority({
        getDb: () => db,
        resolve: () => ({ sessionId: SESSION, dispatchId: null }),
        mailboxEnded: () => false,
        unresolvedCustody: () => 'elsewhere'
      })
      const prepare = vi.spyOn(db.db, 'prepare')
      const getRun = vi.spyOn(db, 'getRun')
      const getDispatch = vi.spyOn(db, 'getDispatchContextById')
      const getOwners = vi.spyOn(db, 'getActiveDispatchMailboxOwners')
      const senderSnapshot = vi.fn(() => ({ name: 'worker', agent: null }))

      const step = await admitStructuredMailBatch(
        {
          deps: {
            getDb: () => db,
            getMessageWaiters: () => undefined,
            resolveStructuredTarget: () => ({ sessionId: SESSION, dispatchId: null }),
            getCliCommand: () => 'orca',
            senderSnapshot,
            conversationPlace: (_sessionId, from) => boundPlace(from),
            host: {
              send: async (input) => {
                sent.push(input.body)
                input.admitted?.()
                return { kind: 'sent', state: 'accepted' }
              },
              observe: async () => ({ kind: 'accepted' }),
              observeMail: async () => ({
                epoch: 'e1',
                state: { kind: 'accepted' },
                body: null,
                withdrawal: 'unknown'
              }),
              wakeQueue: () => undefined,
              withdraw: async () => ({ kind: 'withdrawn' }),
              currentFence: () => 1,
              watchJournal: () => () => undefined
            }
          },
          authority,
          replyFollowUp: () => undefined,
          redeliver: () => undefined
        },
        db,
        mailboxHandle,
        { sessionId: SESSION, dispatchId: null },
        offered,
        senderSnapshot,
        async () => true,
        () => true,
        { holdMode: false, attempted: () => undefined }
      )

      expect(step).toBe('next')
      expect(sent).toHaveLength(count)
      expect(sent.map((body) => isConversationReport(body))).toEqual(
        Array.from({ length: count }, (_, index) => index === 0)
      )
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(2)
      expect(getDispatch).toHaveBeenCalledTimes(2)
      expect(getOwners).toHaveBeenCalledTimes(2)
      expect(senderSnapshot).toHaveBeenCalledTimes(2)
    }
  )

  it.each([5, 50])(
    'mixed-audience already-offered pointer resend split reuses batch metadata (%i)',
    async (count) => {
      const { db, mailboxHandle, messages } = seedRun(count, true)
      const priorCardOp = 'op-folded-pointer-card'
      const resendRows = messages.map((message, index) => {
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(`op-prior-whole-${index}`, message.id)
        const row = {
          mailbox_handle: mailboxHandle,
          message_id: message.id,
          session_id: SESSION,
          operation_id: priorCardOp,
          minted_at_ms: 1
        }
        db.reserveStructuredMailSend(row, undefined, false)
        return { row, renew: true }
      })
      const sent: AgentJournalMessageItem[] = []
      const authority = new StructuredMailAuthority({
        getDb: () => db,
        resolve: () => ({ sessionId: SESSION, dispatchId: null }),
        mailboxEnded: () => false,
        unresolvedCustody: () => 'elsewhere'
      })
      const prepare = vi.spyOn(db.db, 'prepare')
      const getRun = vi.spyOn(db, 'getRun')
      const getDispatch = vi.spyOn(db, 'getDispatchContextById')
      const getOwners = vi.spyOn(db, 'getActiveDispatchMailboxOwners')
      const senderSnapshot = vi.fn(() => ({ name: 'worker', agent: null }))

      const step = await resendStructuredMailCards(
        {
          deps: {
            getDb: () => db,
            getMessageWaiters: () => undefined,
            resolveStructuredTarget: () => ({ sessionId: SESSION, dispatchId: null }),
            getCliCommand: () => 'orca',
            senderSnapshot,
            conversationPlace: (_sessionId, from) => boundPlace(from),
            host: {
              send: async (input) => {
                sent.push(input.body)
                input.admitted?.()
                return { kind: 'sent', state: 'accepted' }
              },
              observe: async () => ({ kind: 'accepted' }),
              observeMail: async () => ({
                epoch: 'e1',
                state: { kind: 'accepted' },
                body: null,
                withdrawal: 'unknown'
              }),
              wakeQueue: () => undefined,
              withdraw: async () => ({ kind: 'withdrawn' }),
              currentFence: () => 1,
              watchJournal: () => () => undefined
            }
          },
          authority,
          replyFollowUp: () => undefined,
          redeliver: () => undefined
        },
        db,
        mailboxHandle,
        { sessionId: SESSION, dispatchId: null },
        resendRows,
        senderSnapshot
      )

      expect(step).toBe('next')
      expect(sent).toHaveLength(count)
      expect(sent.map((body) => isConversationReport(body))).toEqual(
        Array.from({ length: count }, (_, index) => index === 0)
      )
      expect(
        prepare.mock.calls.filter(([sql]) => String(sql).includes('message_dispatch_provenance'))
      ).toHaveLength(count)
      expect(getRun).toHaveBeenCalledTimes(2)
      expect(getDispatch).toHaveBeenCalledTimes(2)
      expect(getOwners).toHaveBeenCalledTimes(2)
      expect(senderSnapshot).toHaveBeenCalledTimes(2)
    }
  )

  it.each([5, 50])(
    'bound pointer batch of %i historical answers to distinct questions from one Run keeps Run and snapshot lookups constant',
    (count) => {
      const db = new OrchestrationDb(':memory:')
      dbs.push(db)
      const coordSession = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
      const run = db.createRun({
        objective: 'historical answers perf',
        coordinatorHandle: `orca_session_id:${coordSession}`,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: coordSession
      })
      const task = db.createTask({ runId: run.id, spec: 'work' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_worker',
        creator: { kind: 'terminal', handle: `orca_session_id:${coordSession}` },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const mailboxHandle = `dispatch:${dispatch.id}`
      const messages = Array.from({ length: count }, (_, index) => {
        const { question } = db.createQuestion({
          runId: run.id,
          dispatchId: dispatch.id,
          askerHandle: 'term_worker',
          question: `q${index}`
        })
        const { message } = db.answerQuestion({
          messageId: question.message_id,
          runId: run.id,
          body: `a${index}`,
          consumerGeneration: run.consumer_generation
        })
        return db.getMessageById(message.id)!
      })
      const getRun = vi.spyOn(db, 'getRun')
      const senderSnapshot = vi.fn(() => ({ name: 'coord', agent: null }))

      const pointer = structuredMailPointerBatchMessage({
        db,
        mailboxHandle,
        dispatchId: dispatch.id,
        members: messages,
        cliCommand: 'orca',
        senderSnapshot,
        sessionId: SESSION,
        conversationPlace: boundPlace
      })
      expect(pointer).not.toBeNull()
      expect(getRun).toHaveBeenCalledTimes(2)
      expect(senderSnapshot).toHaveBeenCalledTimes(1)
    }
  )
})

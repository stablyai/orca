// Bound folded mail cards (pointer and whole) must validate per-member conversation routing without
// repeating provenance or lineage database reads per member (50->100 provenance, 1->51 lineage).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import {
  structuredMailBatchMessage,
  structuredMailPointerBatchMessage
} from './structured-mail-batch'

const SESSION = '00000000-0000-4000-8000-000000000001'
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
})

import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailBatchSource } from './structured-mail-source'
import { structuredMailBatchMessage } from './structured-mail-batch'
import { storedMessageBody } from '../../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentMessageDisplayText } from '../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { foldedMailCard } from '../../../../../shared/agent-session/view/messages/folded-mail-card'
import { agentMessageSenderCanOpen } from '../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { offersReplyHint } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { agentMessageSender } from '../senders/agent-message-sender'
import { openerAnswerDeliveryId } from '../../../../external-conversations/external-conversation-turn-opener'

describe('structured mail answerDeliveryId coalescing', () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
  })

  function batchFor(deliveryIds: readonly (string | undefined)[], sameWorker = false) {
    db?.close()
    db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'thread work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const messages = deliveryIds.map((answerDeliveryId, index) => {
      const task = db!.tasks.createTask({ runId: run.id, spec: `work-${index}` })
      const handle = sameWorker ? 'term_worker_shared' : `term_worker_${index}`
      const dispatch = db!.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: handle,
        creator: {
          kind: 'terminal',
          handle: 'term_coordinator',
          turnSource: 'connector',
          ...(answerDeliveryId ? { answerDeliveryId } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const message = db!.messages.insertMessage({
        runId: run.id,
        from: handle,
        to: `run:${run.id}`,
        subject: `Done ${index}`,
        type: 'worker_done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
        senderDispatchId: dispatch.id
      })
      db!.db
        .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
        .run(dispatch.id)
      return message
    })
    return {
      messages,
      ...structuredMailBatchSource({
        db,
        mailboxHandle: `run:${run.id}`,
        dispatchId: null,
        batch: messages,
        senderSnapshot: (sender) => ({ name: sender.address, agent: null })
      })
    }
  }

  const conversation = { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' }

  it('fails closed when coalesced workers came from different deliveries (different or same handle)', () => {
    const differentWorkers = batchFor(['d-teammate', 'd-owner'], false)
    const differentMembers = differentWorkers.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: differentWorkers.from },
        conversation
      )
    ).toBeUndefined()
    expect(
      differentMembers.get(differentWorkers.messages[0]!.id)?.senders[0]?.answerDeliveryId
    ).toBe('d-teammate')
    expect(
      differentMembers.get(differentWorkers.messages[1]!.id)?.senders[0]?.answerDeliveryId
    ).toBe('d-owner')

    const sameWorker = batchFor(['d-teammate', 'd-owner'], true)
    const sameMembers = sameWorker.memberSources()
    expect(
      openerAnswerDeliveryId(
        { kind: 'message', role: 'user', blocks: [], from: sameWorker.from },
        conversation
      )
    ).toBeUndefined()
    expect(sameMembers.get(sameWorker.messages[0]!.id)?.senders[0]?.answerDeliveryId).toBe(
      'd-teammate'
    )
    expect(sameMembers.get(sameWorker.messages[1]!.id)?.senders[0]?.answerDeliveryId).toBe(
      'd-owner'
    )
  })
})

it('keeps each message with the worker that sent it when a reused terminal shares one address', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'reused terminal',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const names = new Map<string, string>()
    const send = (name: string, subject: string) => {
      const task = db.tasks.createTask({ runId: run.id, spec: subject })
      const dispatch = db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_shared',
        creator: { kind: 'terminal', handle: 'term_coordinator' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      names.set(dispatch.id, name)
      const message = db.messages.insertMessage({
        runId: run.id,
        from: 'term_shared',
        to: `run:${run.id}`,
        subject,
        body: `${subject} body`,
        senderDispatchId: dispatch.id
      })
      db.db
        .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
        .run(dispatch.id)
      return message
    }
    const messages = [send('Docs worker', 'Docs ready'), send('Tests worker', 'Tests pass')]
    const written = structuredMailBatchMessage({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      cliCommand: 'orca',
      members: messages.map((message) => ({ message, followUp: undefined })),
      senderSnapshot: (_party, reportedDispatchId) => ({
        name: names.get(reportedDispatchId ?? '') ?? null,
        agent: null
      })
    })!
    const stored = storedMessageBody.parse(JSON.parse(JSON.stringify(written)))
    const from = readAgentMessageSource(stored.from)!
    const card = foldedMailCard(written.blocks, from)!

    expect(card.items.map(({ subject, sender }) => [subject, sender.name])).toEqual([
      ['Docs ready', 'Docs worker'],
      ['Tests pass', 'Tests worker']
    ])
    expect(card.singleSender).toBe(false)
    const text = agentMessageDisplayText(written.blocks, from)
    expect(text).toContain('**Docs worker**')
    expect(text).toContain('**Tests worker**')
  } finally {
    db.close()
  }
})

it("opens a terminal or chat sender, never one of Orca's own", () => {
  const canOpen = (address: string) =>
    agentMessageSenderCanOpen(
      agentMessageSender(address, null, () => ({ name: null, agent: null }))
    )

  expect({
    'orca:side-chat': canOpen('orca:side-chat'),
    'orca:automations': canOpen('orca:automations'),
    'orca:background-tasks': canOpen('orca:background-tasks'),
    'orca:items': canOpen('orca:items'),
    'orca:side-chat on Office': canOpen('orca:side-chat on Office'),
    term_worker: canOpen('term_worker'),
    chat: canOpen('orca_session_id:11111111-1111-4111-8111-111111111111')
  }).toEqual({
    'orca:side-chat': false,
    'orca:automations': false,
    'orca:background-tasks': false,
    'orca:items': false,
    'orca:side-chat on Office': false,
    term_worker: true,
    chat: true
  })
  expect(offersReplyHint('orca:side-chat', 'status')).toBe(false)
  expect(offersReplyHint('term_worker', 'status')).toBe(true)
})

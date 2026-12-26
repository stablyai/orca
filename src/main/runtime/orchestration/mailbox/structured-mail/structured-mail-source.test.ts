import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailBatchSource, structuredMailMessage } from './structured-mail-source'
import { formatMessagePointer } from '../formatting/message-formatting'
import { structuredMailBatchMessage } from './structured-mail-batch'
import { storedMessageBody } from '../../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { readAgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentMessageDisplayText } from '../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { foldedMailCard } from '../../../../../shared/agent-session/view/messages/folded-mail-card'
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

it('emits native Antigravity MCP reply, follow-up, and pointer guidance only when opted in', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'native mail hints',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const message = db.messages.insertMessage({
      runId: run.id,
      from: 'term_peer',
      to: 'dispatch:ctx_123',
      subject: 'Question',
      body: 'Need status',
      type: 'question'
    })
    const workerMail = structuredMailMessage({
      db,
      mailboxHandle: 'dispatch:ctx_123',
      dispatchId: 'ctx_123',
      message,
      cliCommand: 'orca',
      followUp: undefined,
      nativeReportingRole: 'worker',
      senderSnapshot: () => ({ name: 'Peer', agent: null })
    })
    const workerText = workerMail.body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    expect(workerText).toContain(`[Reply: orca_worker_reply({ id: "${message.id}", body: "..." })]`)
    expect(workerText).toContain('orca_worker_reply({ id: "<msg>", body: "<answer>" })')
    expect(workerText).not.toContain('orca orchestration reply --id')

    const botMail = structuredMailMessage({
      db,
      mailboxHandle: 'orca_session_id:11111111-1111-4111-8111-111111111111',
      dispatchId: null,
      message,
      cliCommand: 'orca',
      followUp: { kind: 'send', dispatchId: 'ctx_999', active: false },
      nativeReportingRole: 'bot',
      senderSnapshot: () => ({ name: 'Peer', agent: null })
    })
    const botText = botMail.body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    expect(botText).toContain(
      'To give this worker more work: orca_bot_send_message({ to: "dispatch:ctx_999", type: "handoff", subject: "...", body: "..." })'
    )
    expect(botText).toContain('orca_bot_reply_message({ id: "<msg>", body: "<answer>" })')
    expect(botText).not.toContain('orca orchestration send --to dispatch:ctx_999')

    const cliMail = structuredMailMessage({
      db,
      mailboxHandle: 'dispatch:ctx_123',
      dispatchId: 'ctx_123',
      message,
      cliCommand: 'orca',
      followUp: undefined,
      senderSnapshot: () => ({ name: 'Peer', agent: null })
    })
    const cliText = cliMail.body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    expect(cliText).toContain(`[Reply: orca orchestration reply --id ${message.id} --body '...']`)

    expect(
      formatMessagePointer(
        1,
        'dispatch:ctx_123',
        'orca',
        undefined,
        undefined,
        [message.id],
        'worker'
      )
    ).toContain('orca_worker_check({ dispatchId: "ctx_123", unread: true })')
    expect(
      formatMessagePointer(1, undefined, 'orca', undefined, undefined, [message.id], 'bot')
    ).toContain('orca_bot_check_messages({ unread: true })')
    expect(
      formatMessagePointer(1, 'dispatch:ctx_123', 'orca', undefined, undefined, [message.id], null)
    ).toContain('orca orchestration check --dispatch ctx_123')
  } finally {
    db.close()
  }
})

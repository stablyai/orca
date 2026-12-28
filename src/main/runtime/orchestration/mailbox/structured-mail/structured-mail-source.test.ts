import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { codexWorkerReportInput } from '../../../../codex/structured/turns/codex-worker-report-input'
import { structuredMailBatchSource, structuredMailMessage } from './structured-mail-source'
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

it('keeps worker evidence out of retained Codex text without losing it on journal replay', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'check results',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'verify' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const message = db.messages.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: `run:${run.id}`,
      type: 'worker_done',
      subject: 'Checked 🐋',
      body: 'Evidence in results.csv',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderDispatchId: dispatch.id
    })
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    const { body } = structuredMailMessage({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      cliCommand: 'orca-ide',
      message,
      followUp: { kind: 'send', dispatchId: dispatch.id, active: false },
      senderSnapshot: (sender) => ({ name: sender.address, agent: null })
    })
    const stored = storedMessageBody.parse(JSON.parse(JSON.stringify(body)))
    const replay = { ...body, from: readAgentMessageSource(stored.from) }
    const cli = { managed: true, runningVersion: '0.180.0' }
    const report = codexWorkerReportInput(cli, replay)
    expect(report).toBeDefined()
    expect(report?.input[0]?.text).toContain(
      `\`orca-ide orchestration inbox --id ${message.id} --run ${run.id} --full\``
    )
    expect(report?.input[0]?.text).not.toContain('results.csv')
    const context = report?.additionalContext.orca_worker_report
    expect(context?.kind).toBe('untrusted')
    expect(context?.value).toContain('Evidence in results.csv')
    expect(context?.value).toContain(`dispatch:${dispatch.id}`)
    expect(codexWorkerReportInput({ ...cli, runningVersion: null }, replay)).toBeUndefined()
    const original = replay.blocks[0]
    if (original?.type !== 'text') {
      throw new Error('Missing report')
    }
    const routed = { type: 'text' as const, text: `${original.text}\nAnswer in the thread` }
    expect(codexWorkerReportInput(cli, { ...replay, blocks: [routed] })).toBeUndefined()
  } finally {
    db.close()
  }
})

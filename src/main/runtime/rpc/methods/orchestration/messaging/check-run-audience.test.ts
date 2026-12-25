import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ExternalConversationSeam } from '../../../../../external-conversations/external-conversation-seam'
import type { ExternalConversationLink } from '../../../../../../shared/connectors/external-conversation-link'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredMailMessage } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import { ORCHESTRATION_UNBOUND_RUN_ID } from '../../../../../../shared/orchestration/orchestration-rpc-contract'
import type { RpcContext } from '../../../core'

const SESSION = testOrcaSessionId('bound-bot-thread-session')
const SESSION_HANDLE = formatOrcaSessionAddress(SESSION)
const PANE_KEY = `chat:${SESSION}`

const CheckReceipt = z.object({
  messages: z.array(z.object({ id: z.string() })).default([]),
  count: z.number(),
  next: z.string().optional(),
  timedOut: z.boolean().optional()
})

function makeLink(botKind: 'bot' | 'bot-chat' = 'bot'): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:C1:1700000000.000001',
    paneKey: PANE_KEY,
    sessionId: SESSION,
    agent: 'claude',
    title: '#ops thread',
    createdAt: 1,
    bot: { botId: 'bot_ops', kind: botKind }
  }
}

function makeLinkStore(links: ExternalConversationLink[]) {
  return {
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'wt_ops', externalConversations: links }]
  }
}

function makeOpenerItem(
  body: AgentJournalRenderItem['body'],
  itemId: string
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture only needs itemId, observedAt, and body for opener classification.
  return { itemId, observedAt: 1, body } as AgentJournalRenderItem
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('orchestration.check audience isolation on bound external conversations', () => {
  const harness = createOrchestrationRpcHarness()
  let activeOpener: AgentJournalRenderItem | null = null
  let withdrawn: { sessionId: string; operationId: string }[] = []

  afterEach(() => {
    activeOpener = null
    withdrawn = []
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  async function callCheck(params: Record<string, unknown>, ctx: RpcContext) {
    return CheckReceipt.parse(await harness.call('orchestration.check', params, ctx))
  }

  function setupBoundEnv(options?: { linked?: boolean; botKind?: 'bot' | 'bot-chat' }) {
    const { db, runtime } = harness.setup(false)
    const links = options?.linked === false ? [] : [makeLink(options?.botKind ?? 'bot')]
    const store = makeLinkStore(links)
    const seam = new ExternalConversationSeam({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal in-memory link store stub for unit test.
      store: store as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passthrough receipts stub for unit test.
      receipts: { run: async (_k, _id, _op, _a, fn) => fn() } as never,
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {}
    })
    vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue(seam)

    const fakeHost = {
      deps: {
        store: {
          getConversation: (sessionId: string) =>
            sessionId === SESSION ? { currentFence: 'fence-1' } : undefined,
          getRecord: () => undefined,
          listConversations: () => [],
          listRecords: () => []
        }
      },
      publishBackgroundTasks: () => {},
      publishedWork: (sessionId: string) =>
        sessionId === SESSION ? { activeTurnOpener: activeOpener } : undefined,
      conversation: async () => ({
        journal: { queuedMessages: { get: async () => ({ state: 'waiting' as const }) } }
      }),
      queuedMessageDelete: async (
        _caller: unknown,
        input: { envelope: { sessionId: string }; messageId: string }
      ) => {
        withdrawn.push({ sessionId: input.envelope.sessionId, operationId: input.messageId })
        return { ok: true, value: { deleted: true } }
      },
      observeMail: async () => ({
        epoch: 'e1',
        state: { kind: 'absent' as const },
        body: null,
        withdrawal: 'absent' as const
      }),
      holdMailSources: async () => ({
        current: () => true,
        observations: [],
        release: () => {}
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal structured host stub supplying publishedWork, conversation and queuedMessageDelete.
    setStructuredAgentSessionHost(fakeHost as unknown as StructuredAgentSessionHost)

    const caller: OrchestrationSessionCaller = {
      address: SESSION_HANDLE,
      terminalHandle: null,
      paneKey: PANE_KEY,
      orcaSessionId: SESSION,
      sessionId: SESSION,
      workspaceId: 'wt_ops'
    }

    const ctx: RpcContext = {
      runtime,
      orchestrationCaller: caller
    }

    const run = db.createRun({
      objective: 'bound thread run',
      coordinatorHandle: SESSION_HANDLE,
      coordinatorPaneKey: PANE_KEY,
      coordinatorOrcaSessionId: SESSION
    })
    const mailbox = `run:${run.id}`

    function addRunMessage(
      audience: 'connector' | 'orca',
      index: number,
      opts?: { alreadyOffered?: boolean; reserveOpId?: string }
    ): MessageRow {
      const task = db.createTask({ runId: run.id, spec: `work ${index}` })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `term_worker_${index}`,
        creator: {
          kind: 'terminal',
          handle: SESSION_HANDLE,
          ...(audience === 'connector' ? { turnSource: 'connector' as const } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const message = db.insertMessage({
        runId: run.id,
        from: `term_worker_${index}`,
        to: mailbox,
        subject: `${audience} report ${index}`,
        body: `secret-${audience}-body-${index}`,
        type: 'escalation',
        senderDispatchId: dispatch.id
      })
      if (opts?.alreadyOffered) {
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(`op-prior-whole-${index}`, message.id)
      }
      if (opts?.reserveOpId) {
        db.reserveStructuredMailSend(
          {
            mailbox_handle: mailbox,
            message_id: message.id,
            session_id: SESSION,
            operation_id: opts.reserveOpId,
            minted_at_ms: 1_700_000_000_000
          },
          undefined,
          false
        )
      }
      return message
    }

    function pointerOpenerFor(message: MessageRow, itemId: string): AgentJournalRenderItem {
      const rendered = structuredMailMessage({
        db,
        mailboxHandle: mailbox,
        dispatchId: null,
        message,
        allowWhole: false,
        cliCommand: 'orca',
        senderSnapshot: runtime.orchestrationSenderNames.snapshotReader(),
        followUp: undefined,
        sessionId: SESSION
      })
      return makeOpenerItem(rendered.body, itemId)
    }

    return { db, runtime, ctx, run, mailbox, addRunMessage, pointerOpenerFor }
  }

  it('keeps unread Orca-audience sibling out of an external-audience split pointer check --run (STA-21286)', async () => {
    const { db, ctx, run, mailbox, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const connectorMsg = addRunMessage('connector', 0, {
      alreadyOffered: true,
      reserveOpId: 'op-card-connector'
    })
    const orcaMsg = addRunMessage('orca', 1, {
      alreadyOffered: true,
      reserveOpId: 'op-card-orca'
    })

    const card1Opener = pointerOpenerFor(connectorMsg, 'item-card-1')
    const card2Opener = pointerOpenerFor(orcaMsg, 'item-card-2')
    expect(isConversationReport(card1Opener.body)).toBe(true)
    expect(isConversationReport(card2Opener.body)).toBe(false)

    activeOpener = card1Opener
    const first = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(first.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(first.count).toBe(1)
    expect(first.next).toBeUndefined()
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(0)
    expect(withdrawn.map((w) => w.operationId)).toEqual(['op-card-connector'])
    expect(db.getStructuredMailSends(mailbox).some((row) => row.message_id === orcaMsg.id)).toBe(
      true
    )

    const second = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(second.count).toBe(0)
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(0)

    const peeked = await callCheck({ run: run.id, terminal: SESSION_HANDLE, peek: true }, ctx)
    expect(peeked.count).toBe(0)

    activeOpener = card2Opener
    const orcaCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(orcaCheck.messages.map((m) => m.id)).toEqual([orcaMsg.id])
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(1)
  })

  it('keeps unread connector-audience sibling out of an Orca-only turn check --run (orca then connector)', async () => {
    const { db, ctx, run, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const orcaMsg = addRunMessage('orca', 0, {
      alreadyOffered: true,
      reserveOpId: 'op-card-orca'
    })
    const connectorMsg = addRunMessage('connector', 1, {
      alreadyOffered: true,
      reserveOpId: 'op-card-connector'
    })

    activeOpener = pointerOpenerFor(orcaMsg, 'item-card-1')
    const first = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(first.messages.map((m) => m.id)).toEqual([orcaMsg.id])
    expect(first.next).toBeUndefined()
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(1)
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(0)

    activeOpener = pointerOpenerFor(connectorMsg, 'item-card-2')
    const second = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(second.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(1)
  })

  it('still returns same-audience batches together on a bound chat', async () => {
    const { ctx, run, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const firstMsg = addRunMessage('connector', 0, { alreadyOffered: true })
    const secondMsg = addRunMessage('connector', 1, { alreadyOffered: true })

    activeOpener = pointerOpenerFor(firstMsg, 'item-card-both')
    const result = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(result.messages.map((m) => m.id)).toEqual([firstMsg.id, secondMsg.id])
  })

  it('does not filter mixed-audience batches on an unbound chat', async () => {
    const { ctx, run, addRunMessage } = setupBoundEnv({ linked: false })
    const connectorMsg = addRunMessage('connector', 0, { alreadyOffered: true })
    const orcaMsg = addRunMessage('orca', 1, { alreadyOffered: true })

    const result = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(result.messages.map((m) => m.id)).toEqual([connectorMsg.id, orcaMsg.id])
  })

  it('scans past more than one page of wrong-audience unread mail to find matching mail', async () => {
    const { db, ctx, run, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const orcaIds: string[] = []
    for (let i = 0; i < 55; i++) {
      orcaIds.push(addRunMessage('orca', i).id)
    }
    const connectorMsg = addRunMessage('connector', 55)

    activeOpener = pointerOpenerFor(connectorMsg, 'item-card-connector')
    const result = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(result.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(result.next).toBeUndefined()
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(orcaIds.every((id) => db.getMessageById(id)?.read === 0)).toBe(true)
  })

  it('isolates unread direct mail by audience during an external turn', async () => {
    const { db, ctx } = setupBoundEnv()
    db.db
      .prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'req-from-slack',
        'root-slack',
        'bot_ops',
        'bot_other',
        'question',
        0,
        JSON.stringify({
          askedInConversation: SESSION,
          fromSessionId: SESSION
        })
      )
    const answerMsg = db.insertMessage({
      from: 'term_other_bot',
      to: SESSION_HANDLE,
      subject: 'answer to slack ask',
      body: 'public answer',
      type: 'handoff',
      threadId: 'req-from-slack'
    })
    const privatePeerMsg = db.insertMessage({
      from: 'term_other_bot',
      to: SESSION_HANDLE,
      subject: 'private peer note',
      body: 'orca-only secret',
      type: 'handoff'
    })

    activeOpener = makeOpenerItem(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slack question' }],
        connectorConversation: { source: 'slack', externalId: 'T1:C1:1700000000.000001' }
      },
      'item-slack-opener'
    )

    const result = await callCheck(
      { run: ORCHESTRATION_UNBOUND_RUN_ID, terminal: SESSION_HANDLE },
      ctx
    )

    expect(result.messages.map((m) => m.id)).toEqual([answerMsg.id])
    expect(db.getMessageById(answerMsg.id)?.read).toBe(1)
    expect(db.getMessageById(privatePeerMsg.id)?.read).toBe(0)
  })

  it('recovers when a cross-audience outstanding delivery sits ahead of matching mail', async () => {
    const { db, ctx, run, mailbox, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const orcaMsg = addRunMessage('orca', 0)
    const stale = db.getOrCreateMailboxDelivery({
      runId: run.id,
      mailboxHandle: mailbox,
      consumerGeneration: run.consumer_generation
    })
    expect(stale?.messages.map((m) => m.id)).toEqual([orcaMsg.id])

    const connectorMsg = addRunMessage('connector', 1)
    activeOpener = pointerOpenerFor(connectorMsg, 'item-card-connector')

    const extCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(extCheck.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(0)
    expect(db.getDeliveryRaw(stale!.delivery.id)?.status).toBe('fenced')

    activeOpener = pointerOpenerFor(orcaMsg, 'item-card-orca')
    const orcaCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(orcaCheck.messages.map((m) => m.id)).toEqual([orcaMsg.id])
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(1)
  })

  it('continues check --wait past opposite-audience arrivals until matching mail arrives', async () => {
    const { db, runtime, ctx, run, mailbox, addRunMessage } = setupBoundEnv()
    activeOpener = makeOpenerItem(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slack question' }],
        connectorConversation: { source: 'slack', externalId: 'T1:C1:1700000000.000001' }
      },
      'item-slack-wait'
    )

    const waitPromise = callCheck(
      { run: run.id, terminal: SESSION_HANDLE, wait: true, timeoutMs: 2_000 },
      ctx
    )

    await flushMicrotasks()
    const orcaMsg = addRunMessage('orca', 0)
    runtime.notifyMessageArrived(mailbox, orcaMsg.type)

    await flushMicrotasks()
    const connectorMsg = addRunMessage('connector', 1)
    runtime.notifyMessageArrived(mailbox, connectorMsg.type)

    const result = await waitPromise
    expect(result.timedOut).toBe(false)
    expect(result.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(db.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(db.getMessageById(orcaMsg.id)?.read).toBe(0)
  })

  it('avoids rescanning excluded opposite-audience backlog on repeated unchanged checks', async () => {
    const { db, ctx, run, addRunMessage } = setupBoundEnv()
    for (let i = 0; i < 120; i++) {
      addRunMessage('orca', i)
    }
    activeOpener = makeOpenerItem(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slack question' }],
        connectorConversation: { source: 'slack', externalId: 'T1:C1:1700000000.000001' }
      },
      'item-slack-cache'
    )

    const first = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(first.count).toBe(0)

    const prepareSpy = vi.spyOn(db.db, 'prepare')
    const second = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(second.count).toBe(0)
    const sqls = prepareSpy.mock.calls.map(([sql]) => String(sql))
    expect(sqls.some((sql) => sql.includes('message_sender_dispatch'))).toBe(false)
    expect(sqls.some((sql) => sql.includes('SELECT * FROM messages'))).toBe(false)
  })

  it('preserves idx_messages_unread_current_run_type on bound typed peeks', async () => {
    const { db, ctx, run, mailbox } = setupBoundEnv()
    const task = db.createTask({ runId: run.id, spec: 'typed peek' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker_q',
      creator: { kind: 'terminal', handle: SESSION_HANDLE, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    for (let i = 0; i < 60; i++) {
      db.insertMessage({
        runId: run.id,
        from: 'term_worker_q',
        to: mailbox,
        subject: `status ${i}`,
        body: 'noise',
        type: 'status',
        senderDispatchId: dispatch.id
      })
    }
    const questionMsg = db.insertMessage({
      runId: run.id,
      from: 'term_worker_q',
      to: mailbox,
      subject: 'need input',
      body: 'question body',
      type: 'question',
      senderDispatchId: dispatch.id
    })
    activeOpener = makeOpenerItem(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slack question' }],
        connectorConversation: { source: 'slack', externalId: 'T1:C1:1700000000.000001' }
      },
      'item-slack-peek'
    )

    const prepareSpy = vi.spyOn(db.db, 'prepare')
    const peeked = await callCheck(
      { run: run.id, terminal: SESSION_HANDLE, peek: true, types: 'question' },
      ctx
    )

    expect(peeked.messages.map((m) => m.id)).toEqual([questionMsg.id])
    const sqls = prepareSpy.mock.calls.map(([sql]) => String(sql))
    expect(
      sqls.some((sql) => sql.includes('INDEXED BY idx_messages_unread_current_run_type'))
    ).toBe(true)
  })

  it('sees older routed mail without rescanning excluded backlog and avoids repeated typed-peek scans', async () => {
    const { db, ctx, run, addRunMessage } = setupBoundEnv()
    const task = db.createTask({ runId: run.id, spec: 'older direct mail' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker_older',
      creator: { kind: 'terminal', handle: SESSION_HANDLE, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const olderDirect = db.insertMessage({
      runId: run.id,
      from: 'term_worker_older',
      to: 'term_older_alias',
      subject: 'older routed connector report',
      body: 'older connector body',
      type: 'question',
      senderDispatchId: dispatch.id
    })
    for (let i = 0; i < 60; i++) {
      const t = db.createTask({ runId: run.id, spec: `orca q ${i}` })
      const d = db.createDispatchContext({
        taskId: t.id,
        assigneeHandle: `term_orca_q_${i}`,
        creator: { kind: 'terminal', handle: SESSION_HANDLE },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      db.insertMessage({
        runId: run.id,
        from: `term_orca_q_${i}`,
        to: `run:${run.id}`,
        subject: `orca q ${i}`,
        body: 'private',
        type: 'question',
        senderDispatchId: d.id
      })
    }
    const newerConnector = addRunMessage('connector', 99)
    activeOpener = makeOpenerItem(
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slack question' }],
        connectorConversation: { source: 'slack', externalId: 'T1:C1:1700000000.000001' }
      },
      'item-slack-routed'
    )

    const firstPeek = await callCheck(
      { run: run.id, terminal: SESSION_HANDLE, peek: true, types: 'question' },
      ctx
    )
    expect(firstPeek.count).toBe(0)

    const peekSpy = vi.spyOn(db.db, 'prepare')
    const secondPeek = await callCheck(
      { run: run.id, terminal: SESSION_HANDLE, peek: true, types: 'question' },
      ctx
    )
    expect(secondPeek.count).toBe(0)
    expect(
      peekSpy.mock.calls.some(([sql]) => String(sql).includes('message_sender_dispatch'))
    ).toBe(false)
    peekSpy.mockRestore()

    const firstCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(firstCheck.messages.map((m) => m.id)).toEqual([newerConnector.id])

    db.routeUnreadDirectMessagesToRunMailbox(run.id, 'term_older_alias')
    const secondCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(secondCheck.messages.map((m) => m.id)).toEqual([olderDirect.id])
  })

  it.each([
    { cached: 'already cached', peekFirst: true },
    { cached: 'not cached yet', peekFirst: false }
  ])('keeps mail visible to peeks after its take rolls back ($cached)', async ({ peekFirst }) => {
    const { db, ctx, run, mailbox, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const connectorMsg = addRunMessage('connector', 0)
    db.getOrCreateMailboxDelivery({
      runId: run.id,
      mailboxHandle: mailbox,
      consumerGeneration: run.consumer_generation
    })
    addRunMessage('orca', 1)
    activeOpener = pointerOpenerFor(connectorMsg, 'item-card-connector')
    const peek = { run: run.id, terminal: SESSION_HANDLE, peek: true }
    if (peekFirst) {
      expect((await callCheck(peek, ctx)).count).toBe(1)
    }

    await expect(
      callCheck(
        { run: run.id, terminal: SESSION_HANDLE },
        {
          ...ctx,
          recordMutationReceipt: () => {
            throw new Error('receipt write failed')
          }
        }
      )
    ).rejects.toThrow('receipt write failed')

    expect(db.getMessageById(connectorMsg.id)?.read).toBe(0)
    expect((await callCheck(peek, ctx)).messages.map((m) => m.id)).toEqual([connectorMsg.id])
  })
})

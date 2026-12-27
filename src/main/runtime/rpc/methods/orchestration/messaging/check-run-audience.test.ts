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
      receipts: {
        run: async (
          _k: unknown,
          _id: unknown,
          _op: unknown,
          _a: unknown,
          fn: () => Promise<unknown>
        ) => fn()
      } as never,
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {}
    })
    vi.spyOn(runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(seam)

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
      queued: {
        queuedMessageDelete: async (
          _caller: unknown,
          input: { envelope: { sessionId: string }; messageId: string }
        ) => {
          withdrawn.push({ sessionId: input.envelope.sessionId, operationId: input.messageId })
          return { ok: true, value: { deleted: true } }
        }
      },
      observeMail: async () => ({
        epoch: 'e1',
        state: { kind: 'absent' as const },
        body: null,
        withdrawal: 'absent' as const
      }),
      reads: {
        holdMailSources: async () => ({
          current: () => true,
          observations: [],
          release: () => {}
        })
      }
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

    const run = db.runs.createRun({
      objective: 'bound thread run',
      coordinatorHandle: SESSION_HANDLE,
      coordinatorPaneKey: PANE_KEY,
      coordinatorOrcaSessionId: SESSION
    })
    const mailbox = `run:${run.id}`

    function addRunMessage(
      audience: 'connector' | 'orca',
      index: number,
      opts?: {
        alreadyOffered?: boolean
        reserveOpId?: string
        priority?: MessageRow['priority']
      }
    ): MessageRow {
      const task = db.tasks.createTask({ runId: run.id, spec: `work ${index}` })
      const dispatch = db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `term_worker_${index}`,
        creator: {
          kind: 'terminal',
          handle: SESSION_HANDLE,
          ...(audience === 'connector' ? { turnSource: 'connector' as const } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const message = db.messages.insertMessage({
        runId: run.id,
        from: `term_worker_${index}`,
        to: mailbox,
        subject: `${audience} report ${index}`,
        body: `secret-${audience}-body-${index}`,
        type: 'escalation',
        priority: opts?.priority,
        senderDispatchId: dispatch.id
      })
      if (opts?.alreadyOffered) {
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(`op-prior-whole-${index}`, message.id)
      }
      if (opts?.reserveOpId) {
        db.structuredMailSends.reserveStructuredMailSend(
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
    expect(db.inbox.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(db.inbox.getMessageById(orcaMsg.id)?.read).toBe(0)
    expect(withdrawn.map((w) => w.operationId)).toEqual(['op-card-connector'])
    expect(
      db.structuredMailSends
        .getStructuredMailSends(mailbox)
        .some((row) => row.message_id === orcaMsg.id)
    ).toBe(true)

    const second = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(second.count).toBe(0)
    expect(db.inbox.getMessageById(orcaMsg.id)?.read).toBe(0)

    const peeked = await callCheck({ run: run.id, terminal: SESSION_HANDLE, peek: true }, ctx)
    expect(peeked.count).toBe(0)

    activeOpener = card2Opener
    const orcaCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(orcaCheck.messages.map((m) => m.id)).toEqual([orcaMsg.id])
    expect(db.inbox.getMessageById(orcaMsg.id)?.read).toBe(1)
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
    expect(db.inbox.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(orcaIds.every((id) => db.inbox.getMessageById(id)?.read === 0)).toBe(true)
  })

  it('takes urgent mail from past the scanned page in the first batch, each batch oldest first', async () => {
    const { ctx, run, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const older: string[] = []
    const add = (count: number) => {
      for (let i = 0; i < count; i++) {
        addRunMessage('orca', 1000 + older.length, { priority: 'urgent' })
        older.push(addRunMessage('connector', older.length).id)
      }
    }
    add(120)
    const urgent = addRunMessage('connector', 2000, { priority: 'urgent' })
    add(5)
    const high = addRunMessage('connector', 2001, { priority: 'high' })
    activeOpener = pointerOpenerFor(urgent, 'item-card-connector')
    const check = { run: run.id, terminal: SESSION_HANDLE }

    const first = await callCheck(check, ctx)
    expect(first.messages.map((m) => m.id)).toEqual([...older.slice(0, 48), urgent.id, high.id])

    const late = addRunMessage('connector', 2002, { priority: 'high' })
    const typed = await callCheck({ ...check, peek: true, types: 'escalation' }, ctx)
    expect(typed.messages.map((m) => m.id)).toEqual([...older.slice(48), late.id])
    const second = await callCheck(check, ctx)
    expect(second.messages.map((m) => m.id)).toEqual([...older.slice(48, 97), late.id])
    const third = await callCheck(check, ctx)
    expect(third.messages.map((m) => m.id)).toEqual(older.slice(97))
  })

  it('still shows a report rejected after the scan passed it', async () => {
    const { db, ctx, run, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const reports = Array.from({ length: 102 }, (_, index) => addRunMessage('connector', index).id)
    const high = addRunMessage('connector', 102, { priority: 'high' })
    activeOpener = pointerOpenerFor(high, 'item-card-connector')
    const peek = { run: run.id, terminal: SESSION_HANDLE, peek: true }
    const seen = async () => (await callCheck(peek, ctx)).messages.map((m) => m.id)
    expect(await seen()).toEqual([...reports.slice(0, 99), high.id])

    db.inbox.convertLifecycleMessageToRejection(reports[101]!, 'refused', 'late')
    expect(await seen()).toEqual([...reports.slice(0, 98), reports[101], high.id])
  })

  it('finds direct mail by its new type after it is rejected', async () => {
    const { db, ctx, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    activeOpener = pointerOpenerFor(addRunMessage('orca', 0), 'item-card-orca')
    const report = db.messages.insertMessage({
      from: 'term_outside_worker',
      to: SESSION_HANDLE,
      subject: 'direct report',
      type: 'escalation'
    })
    const peek = { run: 'run_unbound', terminal: SESSION_HANDLE, peek: true }
    expect((await callCheck(peek, ctx)).messages.map((m) => m.id)).toEqual([report.id])

    db.inbox.convertLifecycleMessageToRejection(report.id, 'refused', 'late')
    const typed = await callCheck({ ...peek, types: 'status' }, ctx)
    expect(typed.messages.map((m) => m.id)).toEqual([report.id])
  })

  it('recovers when a cross-audience outstanding delivery sits ahead of matching mail', async () => {
    const { db, ctx, run, mailbox, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const orcaMsg = addRunMessage('orca', 0)
    const stale = db.mailboxDeliveries.getOrCreateMailboxDelivery({
      runId: run.id,
      mailboxHandle: mailbox,
      consumerGeneration: run.consumer_generation
    })
    expect(stale?.messages.map((m) => m.id)).toEqual([orcaMsg.id])

    const connectorMsg = addRunMessage('connector', 1)
    activeOpener = pointerOpenerFor(connectorMsg, 'item-card-connector')

    const extCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)

    expect(extCheck.messages.map((m) => m.id)).toEqual([connectorMsg.id])
    expect(db.inbox.getMessageById(connectorMsg.id)?.read).toBe(1)
    expect(db.inbox.getMessageById(orcaMsg.id)?.read).toBe(0)
    expect(db.mailboxDeliveries.getDeliveryRaw(stale!.delivery.id)?.status).toBe('fenced')

    activeOpener = pointerOpenerFor(orcaMsg, 'item-card-orca')
    const orcaCheck = await callCheck({ run: run.id, terminal: SESSION_HANDLE }, ctx)
    expect(orcaCheck.messages.map((m) => m.id)).toEqual([orcaMsg.id])
    expect(db.inbox.getMessageById(orcaMsg.id)?.read).toBe(1)
  })

  it.each([
    { cached: 'already cached', peekFirst: true },
    { cached: 'not cached yet', peekFirst: false }
  ])('keeps mail visible to peeks after its take rolls back ($cached)', async ({ peekFirst }) => {
    const { db, ctx, run, mailbox, addRunMessage, pointerOpenerFor } = setupBoundEnv()
    const connectorMsg = addRunMessage('connector', 0)
    db.mailboxDeliveries.getOrCreateMailboxDelivery({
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

    expect(db.inbox.getMessageById(connectorMsg.id)?.read).toBe(0)
    expect((await callCheck(peek, ctx)).messages.map((m) => m.id)).toEqual([connectorMsg.id])
  })
})

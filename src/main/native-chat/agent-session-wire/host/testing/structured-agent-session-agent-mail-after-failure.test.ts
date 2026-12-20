import { afterEach, describe, expect, it } from 'vitest'
import {
  claudeDispatchMessageContent,
  claudeDispatchInvokesSlashCommand
} from '../../../../claude/structured/dispatch/claude-structured-dispatch-content'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId
} from '../../../../../shared/bots/bot-automation-result-note'
import { projectQueuedMessageCards } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { chatThatTookIt } from '../../../../bots/bot-automation-sessions'
import { deliver, botMessageBody, type BotRunFields } from '../../../../bots/bot-chat-delivery'
import { lookAroundPrompt } from '../../../../bots/bot-look-around-prompt'
import { tidyUpPrompt } from '../../../../bots/bot-memory-tidy-up'
import { tidyUpOpsPrompt } from '../../../../bots/bot-memory-tidy-up-ops-prompt'
import { personSentAfter } from '../../../agent-session-journal/journal-sql-reads'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { messageWords } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  hostTestOperationId,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

// Another agent's mail behind a failed turn runs as the next turn, except after a usage limit; the
// person's own queued follow-ups stay held until the chat continues.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

/** The provider's turn for the person's send `id`. */
async function providerTurn(
  id: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: 'failure'
) {
  await journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(outcome ? { outcome } : {}),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    {
      fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

/** A running turn with the person's follow-up queued behind it; resolves to both ids. */
async function personQueued(): Promise<{ working: string; followUp: string }> {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await providerTurn(working, 'running')
  const result = await rig.send('then fix the tests', 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected a queued follow-up, got ${JSON.stringify(result)}`)
  }
  return { working, followUp: result.value.queued.messageId }
}

/** Another agent's mail; the card id when it queued, or the send id when it ran at once. */
async function mail(
  from: AgentMessageSource = MAIL,
  fence = 1
): Promise<{ queued?: string; sent?: string }> {
  const send = rig.send('update the install docs', 'queue-if-active', {
    internal: true,
    from,
    fence
  })
  const result = await send.result
  if (!result.ok) {
    throw new Error(`mail refused: ${JSON.stringify(result)}`)
  }
  return 'queued' in result.value ? { queued: result.value.queued.messageId } : { sent: send.id }
}

function itemMailSource(ownerFlags: readonly (true | undefined)[]): AgentMessageSource {
  return {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'orca_session_id:test',
      dispatchId: null,
      messages: ownerFlags.map((ownerSourced, index) => ({
        messageId: `msg_item_${index}`,
        runId: 'run-1',
        from: BOT_ITEM_MAIL_SENDER,
        ...(ownerSourced ? { ownerSourced } : {})
      }))
    }
  }
}

describe("another agent's mail after a failed turn", () => {
  it('runs as the next turn while the person’s follow-up stays held', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    await providerTurn(working, 'completed', 'failure')
    expect(await rig.queuePause()).toEqual({ reason: 'failed' })
    const sent = await mail()
    expect(sent.queued).toBeUndefined()
    await eventually(async () =>
      expect((await rig.submission(sent.sent!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('already queued behind a send the agent refused, runs after it', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    await providerTurn(working, 'completed', 'failure')
    const retry = rig.send('try again')
    expect(await retry.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.submission(retry.id))?.handedOverAt).toBeDefined()
    )
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    await rig.settleRejected(retry.id, 'overloaded')
    await eventually(async () =>
      expect((await rig.handoff(sent.queued!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('waits behind a usage limit', async () => {
    rig = await createQueuedMessageTestRig()
    await appendUsageLimitedTurn(journal(), { fence: 1, resetsAt: HOST_TEST_NOW + 60_000 })
    const sent = await mail()
    expect(sent.queued).toBeDefined()
    expect(await journal().queuedMessages.failureHolds()).toBe(true)
    expect(await rig.handoff(sent.queued!)).toBeUndefined()
  })

  it('waits behind a usage limit while another send is still pending', async () => {
    rig = await createQueuedMessageTestRig()
    await appendUsageLimitedTurn(journal(), { fence: 1, resetsAt: HOST_TEST_NOW + 60_000 })
    const pending = rig.send('are you there?')
    expect(await pending.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await rig.submission(pending.id))?.dispatchState).toBe('pending')
    )
    expect(await journal().queuedMessages.failureHolds()).toBe(true)
  })

  it('a Stop still holds the person’s follow-up', async () => {
    rig = await createQueuedMessageTestRig()
    const { working, followUp } = await personQueued()
    expect(await rig.stop()).toMatchObject({ ok: true })
    await providerTurn(working, 'interrupted')
    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'stopped' }))
    expect(await rig.handoff(followUp)).toBeUndefined()
  })

  it('delivers owner-sourced item mail past a usage limit on an evicted background chat', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await rig.host.setSessionTabVisibility(SESSION, false, undefined, { background: true })
    await appendUsageLimitedTurn(journal(), {
      fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence,
      resetsAt: HOST_TEST_NOW + 60_000
    })
    await rig.host.close(SESSION, 'evict')
    expect(rig.host.hasSession(SESSION)).toBe(false)

    const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
    const nonOwner = await mail(itemMailSource([undefined]), fence)
    const mixed = await mail(itemMailSource([true, undefined]), fence)
    expect(nonOwner.queued).toBeDefined()
    expect(mixed.queued).toBeDefined()

    const owner = await mail(itemMailSource([true]), fence)
    expect(owner.queued).toBeUndefined()
    await eventually(async () => {
      if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect((await rig.submission(owner.sent!))?.handedOverAt).toBeDefined()
    })
    expect(await rig.handoff(nonOwner.queued!)).toBeUndefined()
    expect(await rig.handoff(mixed.queued!)).toBeUndefined()
  })

  it('drains queued owner-sourced item mail when the running turn hits a usage limit', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const { working, followUp } = await personQueued()
    const fence = rig.store.requireWritableRecord(SESSION).lease.runtimeFence
    const owner = await mail(itemMailSource([true]), fence)
    expect(owner.queued).toBeDefined()

    await providerTurn(working, 'completed', 'failure')
    await journal().appendItem(
      { provider: 'orca', clientMessageId: 'working-usage-limit' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt: HOST_TEST_NOW + 60_000 }
          }),
          { surface: 'row' }
        )
      },
      {
        fence,
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({
            provider: 'codex',
            threadId: THREAD,
            turnId: `turn-of-${working}`,
            ordinal: 0
          })
        }
      }
    )

    expect(await journal().queuedMessages.failureHolds()).toBe(true)
    await eventually(async () =>
      expect((await rig.handoff(owner.queued!))?.handedOverAt).toBeDefined()
    )
    expect(await rig.handoff(followUp)).toBeUndefined()
  })
})

const run = {
  memorySource: 'Automation Daily',
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Daily',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: 'folder:f1'
    },
    trigger: 'scheduled',
    instructionsLength: 5
  }
} satisfies BotRunFields

function relay(messageId: string, fields: BotRunFields) {
  return deliver(rig.host, rig.host, 'bot-1', SESSION, 'check', undefined, { ...fields, messageId })
}

async function received(id: string) {
  const inputs = () => rig.dispatch.mock.calls.filter(([call]) => call.clientMessageId === id)
  await eventually(() => expect(inputs()).toHaveLength(1))
  return messageWords(inputs()[0]![0].body)
}

async function publishedCards() {
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return projectQueuedMessageCards(page.page.queuedMessages, [], {
    queuePaused: !!page.page.queuePause,
    agentWorking: true
  })
}

it.each(['resume', 'relay'])(
  'runs past a stopped draft and releases it only on %s',
  async (release) => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const { working, followUp } = await personQueued()
    const baseline = (await rig.submission(working))!.handedOverAt!
    const body = botMessageBody('withdrawn before handover')
    const withdrawn = hostTestOperationId()
    await journal().appendSubmission({
      clientMessageId: withdrawn,
      fence: 1,
      origin: 'client',
      source: { kind: 'user' },
      handoverRecorded: true,
      body,
      payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body)
    })
    expect(await rig.stop()).toMatchObject({ ok: true })
    await providerTurn(working, 'interrupted')
    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'stopped' }))
    expect((await rig.submission(withdrawn))?.rejection).toMatchObject({ neverReachedAgent: true })
    const first = hostTestOperationId()
    const pending = relay(first, run)
    expect(await received(first)).toMatch(/Orca sent this automation run[\s\S]*check/)
    expect(await rig.queuePause()).toEqual({ reason: 'stopped' })
    await rig.settleAccepted(first, 'daily')
    await pending
    expect((await rig.submission(first))?.source).toBeUndefined()
    await providerTurn(first, 'running')
    expect(await rig.queuePause()).toEqual({ reason: 'stopped' })
    const next = hostTestOperationId()
    const weekly =
      release === 'relay'
        ? { ...run, automationRun: { ...run.automationRun, runId: 'run-2' } }
        : { memorySource: 'Automation Weekly' }
    expect((await relay(next, weekly)).outcome.kind).toBe('queued')
    expect(await journal().queuedMessages.get(next)).toMatchObject({ unattended: true })
    if (release === 'relay') {
      expect(await publishedCards()).toMatchObject([{ messageId: followUp, hold: 'queue-paused' }])
    } else {
      await journal().appendItem(
        { provider: 'orca', clientMessageId: automationResultNoteClientMessageId('previous') },
        automationResultNoteBody({
          automationId: 'daily',
          automationName: 'Daily',
          botName: 'Scout',
          runId: 'previous',
          trigger: 'schedule',
          outcome: 'finished',
          result: 'reports are ready',
          at: HOST_TEST_NOW
        }),
        {
          fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    }
    await providerTurn(first, 'completed')
    await eventually(async () => expect((await rig.handoff(next))?.handedOverAt).toBeDefined())
    const second = await rig.handoffId(next)
    const update = await received(second)
    expect(update).toContain(
      release === 'relay' ? 'Orca sent this automation run' : 'Orca sent this background update'
    )
    expect(update).not.toContain('reports are ready')
    expect(update).not.toContain('withdrawn before handover')
    await rig.settleAccepted(second, 'weekly')
    await providerTurn(second, 'completed')
    expect(await journal().reads.latestPersonAcceptedAt()).toBe(baseline)
    expect(await personSentAfter(journal().reads, baseline)).toBe(false)
    expect(await rig.queuePause()).toEqual({ reason: 'stopped' })
    expect(await rig.handoff(followUp)).toBeUndefined()
    if (release === 'resume') {
      expect(
        await rig.host.queuedMessagesResume(QUEUED_RIG_CALLER, {
          envelope: {
            ...rig.envelope({}, 'agentSession.queuedMessagesResume', hostTestOperationId()),
            expectedRuntimeFence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence
          }
        })
      ).toMatchObject({ ok: true })
    } else {
      const human = hostTestOperationId()
      const sent = relay(human, { images: [{ path: '/fixture/image.png' }], quoted: [[0, 2]] })
      expect(await received(human)).toBe('check')
      await rig.settleAccepted(human, 'human')
      await sent
      await providerTurn(human, 'completed')
      expect(await personSentAfter(journal().reads, baseline)).toBe(true)
    }
    await eventually(async () => expect((await rig.handoff(followUp))?.handedOverAt).toBeDefined())
    const released = await received(await rig.handoffId(followUp))
    expect(released).toContain('then fix the tests')
    if (release === 'resume') {
      expect(released).toContain('reports are ready')
      expect(released).toContain('withdrawn before handover')
    }
    expect(await rig.queuePause()).toBeNull()
  }
)

it.each(['stop', 'restart'])(
  'keeps Resume for a lone automation queued before %s',
  async (hold) => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(working, 'running')
    const id = hostTestOperationId()
    expect((await relay(id, run)).outcome.kind).toBe('queued')
    if (hold === 'restart') {
      await rig.restartHostProcess()
    } else {
      expect(await rig.stop()).toMatchObject({ ok: true })
      await providerTurn(working, 'interrupted')
    }
    const reason = hold === 'restart' ? 'restarted' : 'stopped'
    expect(await publishedCards()).toMatchObject([{ messageId: id, hold: 'queue-paused' }])
    expect(await rig.queuePause()).toEqual({ reason })
    expect(await journal().queuedMessages.get(id)).toMatchObject({
      state: 'waiting',
      unattended: true
    })
    const result = await mail()
    await received(result.sent!)
    await rig.settleAccepted(result.sent!, 'report')
    expect(await rig.queuePause()).toEqual({ reason })
    expect(await rig.handoff(id)).toBeUndefined()
    expect(await rig.resume()).toMatchObject({ ok: true })
    await eventually(async () => expect((await rig.handoff(id))?.handedOverAt).toBeDefined())
    expect(await received(await rig.handoffId(id))).toContain('Orca sent this automation run')
  }
)

it('returns a run with its own id after failed startup', async () => {
  rig = await createQueuedMessageTestRig()
  const sessionId = 'session-failed-start'
  rig.failNextStart(new AgentSessionAcquisitionRefusal('Offline', 'notSignedIn'))
  const firstMessage = {
    clientMessageId: hostTestOperationId(),
    body: botMessageBody('check', run)
  }
  expect(
    await rig.host.create(
      { callerKey: 'bot:scout' },
      createTestParams(firstMessage, {}, sessionId),
      { firstMessage }
    )
  ).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(
      await rig.journal(sessionId).queuedMessages.get(firstMessage.clientMessageId)
    ).toMatchObject({ state: 'returned', unattended: true, body: { origin: 'automation-run' } })
  )
})

it('attributes bot openings and preserves human openings and pre-registration cancellation', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  async function open(name: string, text: string, bot = true, cancelled = false) {
    const sessionId = `session-${name}`
    const clientMessageId = hostTestOperationId()
    const firstMessage = { clientMessageId, body: botMessageBody(text) }
    const result = await rig.host.create(
      { callerKey: bot ? 'bot:scout' : 'client-1' },
      createTestParams(firstMessage, {}, sessionId),
      { firstMessage, beforeDelivery: () => !cancelled }
    )
    expect(result).toMatchObject({ ok: true })
    const submission = await rig.submission(clientMessageId, sessionId)
    expect(submission?.origin).toBe(bot ? 'host' : 'client')
    expect(submission?.source).toEqual(bot ? undefined : { kind: 'user' })
    if (cancelled) {
      expect(submission?.dispatchState).toBe('rejected')
      expect(submission?.handedOverAt).toBeUndefined()
    } else {
      expect(await received(clientMessageId)).toContain(
        bot ? 'Orca started this background run' : 'hello'
      )
    }
  }
  await open(
    'look',
    lookAroundPrompt({ focus: '', history: { open: [], started: [], dismissed: [] } })
  )
  await open('tidy', tidyUpPrompt({ memory: '', files: [], chats: [], today: '2026-12-14' }))
  await open('ops', tidyUpOpsPrompt({ snapshot: [], files: [], chats: [] }))
  await open('human', 'hello', false)
  await open('withdraw', 'never send', true, true)
})

it('refuses a run while the queue still has room for a person', async () => {
  rig = await createQueuedMessageTestRig()
  await rig.workingSend()
  for (let i = 0; i < 4; i++) {
    expect(await rig.send('x'.repeat(200_000), 'queue-if-active').result).toMatchObject({
      ok: true
    })
  }
  const refused = await relay(hostTestOperationId(), run)
  expect(refused.outcome).toMatchObject({
    kind: 'refused',
    refusal: { details: { reason: 'queueTooLarge' } }
  })
  expect(() => chatThatTookIt(refused)).toThrow()
  expect((await relay(hostTestOperationId(), {})).outcome.kind).toBe('queued')
})

it('preserves a scheduled Claude command verbatim without making it personal', async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const id = hostTestOperationId()
  const pending = deliver(rig.host, rig.host, 'bot-1', SESSION, '/recap', undefined, {
    ...run,
    automationRun: { ...run.automationRun, instructionsLength: 6 },
    messageId: id
  })
  await received(id)
  const content = await claudeDispatchMessageContent(rig.dispatch.mock.calls[0]![0].body)
  expect(claudeDispatchInvokesSlashCommand(content)).toBe(true)
  expect(content).toEqual([{ type: 'text', text: '/recap' }])
  await rig.settleAccepted(id, 'recap')
  await pending
  expect(await journal().reads.latestPersonAcceptedAt()).toBeNull()
})

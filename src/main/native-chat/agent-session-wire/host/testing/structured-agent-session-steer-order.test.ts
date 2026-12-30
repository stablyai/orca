import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}

const TASK: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'task', runId: 'run_1', taskId: 'task_1', dispatchId: 'ctx_1' }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A running turn whose agent has not read `first` yet, so every later steer waits in the queue. */
async function turnWithUnread(
  first: 'mail' | 'task' | 'steer',
  options?: Parameters<typeof createQueuedMessageTestRig>[0]
): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig(options)
  rig = current
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await writeTurn(current, 'turn-of-working', working, 'running')
  await eventually(() => expect(current.host.readStatusSummary(SESSION)?.status).toBe('working'))
  await (first === 'steer'
    ? current.send('unread').result
    : current.send('unread', first === 'mail' ? 'queue-if-active' : undefined, {
        internal: true,
        from: first === 'mail' ? MAIL : TASK
      }).result)
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread']))
  return current
}

async function writeTurn(
  current: QueuedMessageTestRig,
  turnId: string,
  openedBy: string,
  state: 'running' | 'completed'
): Promise<void> {
  await current.journal().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
    {
      kind: 'turn',
      turnId,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(openedBy),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

function texts(current: QueuedMessageTestRig): string[] {
  return current.dispatch.mock.calls.flatMap(([{ body }]) =>
    body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  )
}

async function queue(current: QueuedMessageTestRig, text: string): Promise<string> {
  const sent = await current.send(text, 'queue-if-active').result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error(`expected ${text} to queue`)
  }
  return sent.value.queued.messageId
}

it.each(['mail', 'steer'] as const)(
  'hands over steers waiting behind unread %s, oldest first, before a later card Sent now',
  async (first) => {
    const current = await turnWithUnread(first)
    await current.send('one').result
    await current.send('two').result
    const next = await queue(current, 'next')

    expect(await current.sendNow(next)).toMatchObject({ ok: true })
    await eventually(() =>
      expect(texts(current)).toEqual(['work on this', 'unread', 'one', 'two', 'next'])
    )
    expect(await current.drafts()).toEqual([])
  }
)

it('leaves ordinary cards, mail and steers choosing other settings queued ahead of a Send now', async () => {
  const current = await turnWithUnread('steer', { reportsEffort: 'xhigh' })
  const ordinary = await queue(current, 'ordinary')
  await current.send('mail', undefined, { from: MAIL }).result
  await current.journal().queuedMessages.insert({
    messageId: 'other-effort',
    body: hostTestMessage('other-effort'),
    unattended: false,
    deliveryMode: 'steer',
    options: { effort: 'low' },
    optionsAgent: 'codex'
  })
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread', 'next']))
  const waiting = await current.drafts()
  expect(waiting).toHaveLength(3)
  expect(waiting).toContainEqual({ messageId: ordinary, state: 'waiting' })
  expect(waiting).toContainEqual({ messageId: 'other-effort', state: 'waiting' })
})

it('sends no steer ahead of a pressed card its guard refuses', async () => {
  let refused: string | undefined
  const current = await turnWithUnread('steer', {
    hostDeps: {
      assertQueuedMessageAllowed: (_session, id) => {
        if (id === refused) {
          throw new Error('refused')
        }
      }
    }
  })
  await current.send('one').result
  refused = await queue(current, 'next')

  await expect(current.sendNow(refused)).rejects.toThrow('refused')
  expect(texts(current)).toEqual(['work on this', 'unread'])
  expect((await current.drafts()).map((draft) => draft.state)).toEqual(['waiting', 'waiting'])
})

it('neither loses nor repeats a message when an update closes partway through a Send now', async () => {
  let admission = new TerminalUpdateAdmission()
  let pressed = false
  const current = await turnWithUnread('steer', {
    hostDeps: {
      onMessageAdmitted: () => {
        if (pressed) {
          admission.close(60_000, 'update')
        }
      }
    }
  })
  bindOrcadStopTerminalAdmission(admission)
  try {
    await current.send('one').result
    await current.send('two').result
    const next = await queue(current, 'next')
    pressed = true

    expect(await current.sendNow(next)).toMatchObject({
      ok: false,
      refusal: { code: 'execution_owner_reconciling' }
    })
    await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread', 'one']))
    expect((await current.drafts()).map((draft) => draft.state)).toEqual(['waiting', 'waiting'])

    pressed = false
    admission = new TerminalUpdateAdmission()
    bindOrcadStopTerminalAdmission(admission)
    expect(await current.sendNow(next)).toMatchObject({ ok: true })
    await eventually(() =>
      expect(texts(current)).toEqual(['work on this', 'unread', 'one', 'two', 'next'])
    )
    expect(await current.drafts()).toEqual([])
  } finally {
    bindOrcadStopTerminalAdmission(new TerminalUpdateAdmission())
  }
})

it("hands one of a person's steers past unread mail and holds the rest in order", async () => {
  const current = await turnWithUnread('mail', {
    wrapAdapter: (adapter) => Object.assign(adapter, { takesSendNow: () => 'past-mail' as const })
  })
  await current.send('one').result
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread', 'one']))
  const two = current.send('two')
  await two.result
  const mail = current.send('later mail', undefined, { from: MAIL })
  await mail.result
  expect(texts(current)).toEqual(['work on this', 'unread', 'one'])
  expect(await current.drafts()).toEqual([
    { messageId: two.id, state: 'waiting' },
    { messageId: mail.id, state: 'waiting' }
  ])
})

it("keeps a person's steer behind another agent's Task that is still unread", async () => {
  const current = await turnWithUnread('task', {
    wrapAdapter: (adapter) => Object.assign(adapter, { takesSendNow: () => 'past-mail' as const })
  })
  const one = current.send('one')
  await one.result
  expect(texts(current)).toEqual(['work on this', 'unread'])
  expect(await current.drafts()).toEqual([{ messageId: one.id, state: 'waiting' }])
})

it("keeps a person's steer behind unread mail that itself opened the running turn", async () => {
  const current = await turnWithUnread('mail', {
    wrapAdapter: (adapter) => Object.assign(adapter, { takesSendNow: () => 'past-mail' as const })
  })
  const [working, unread] = current.dispatch.mock.calls.map(([sent]) => sent.clientMessageId)
  await writeTurn(current, 'turn-of-working', working!, 'completed')
  // Claude's output can come before its echo, so the mail is still unread in its own turn.
  await writeTurn(current, 'turn-of-mail', unread!, 'running')
  const one = current.send('one')
  await one.result
  expect(texts(current)).toEqual(['work on this', 'unread'])
  expect(await current.drafts()).toEqual([{ messageId: one.id, state: 'waiting' }])
  await current.settleAccepted(unread!, 'unread')
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread', 'one']))
})

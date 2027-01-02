import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { queuedImageReaderEvent } from '../../publication/history/agent-session-queued-image-reader'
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

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A running turn whose agent has not read `first` yet, so every later steer waits in the queue. */
async function turnWithUnread(
  first: 'mail' | 'steer',
  options?: Parameters<typeof createQueuedMessageTestRig>[0]
): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig(options)
  rig = current
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await current.journal().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-of-working', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'turn-of-working',
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(working),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(() => expect(current.host.readStatusSummary(SESSION)?.status).toBe('working'))
  await (first === 'mail'
    ? current.send('unread', 'queue-if-active', { internal: true, from: MAIL }).result
    : current.send('unread').result)
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread']))
  return current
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

it('hands a steer over past unread mail, keeping ordinary cards queued and sending nothing twice', async () => {
  const current = await turnWithUnread('mail')
  const ordinary = await queue(current, 'ordinary')
  await current.send('question').result

  await eventually(() => expect(texts(current)).toEqual(['work on this', 'unread', 'question']))
  expect(await current.drafts()).toEqual([{ messageId: ordinary, state: 'waiting' }])
  const [mail] = await current.journal().reads.pendingSubmissions()
  await current.settleAccepted(mail!.clientMessageId, 'working')
  expect(texts(current)).toEqual(['work on this', 'unread', 'question'])
})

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

/** The queued message ids a current and an older reader were last sent. */
async function shownTo(current: QueuedMessageTestRig): Promise<Record<string, string[]>> {
  const shown: Record<string, string[]> = {}
  for (const [id, reader] of Object.entries({
    current: {},
    older: { projectJournalEvent: queuedImageReaderEvent }
  })) {
    await current.host.subscribe({
      id,
      sessionId: SESSION,
      ...reader,
      emit: (event) => {
        const cards = 'page' in event ? event.page.queuedMessages : undefined
        const sent = ('queuedMessages' in event ? event.queuedMessages : undefined) ?? cards
        if (sent) {
          shown[id] = sent.map((card) => card.messageId)
        }
      }
    })
  }
  return shown
}

it('shows mail to current and older readers when the check that should hand it over fails', async () => {
  let broken = false
  const checked = vi.fn((): 'owed' => {
    if (broken) {
      throw new Error('mailbox unreadable')
    }
    return 'owed'
  })
  const current = await turnWithUnread('mail', { hostDeps: { queuedAgentMessageOwed: checked } })
  const shown = await shownTo(current)
  await eventually(() => expect(shown).toEqual({ current: [], older: [] }))

  broken = true
  checked.mockClear()
  const { id, result } = current.send('late', 'queue-if-active', { internal: true, from: MAIL })
  await result
  await eventually(() => expect(shown).toEqual({ current: [id], older: [id] }))
  // Showing it starts no further check.
  expect(checked).toHaveBeenCalledTimes(1)
  expect(texts(current)).toEqual(['work on this', 'unread'])
})

it('shows mail that arrived on a journal opened while a check of the one before it was due', async () => {
  const current = await turnWithUnread('mail')
  const ordinary = await queue(current, 'ordinary')
  const shown = await shownTo(current)
  await eventually(() => expect(shown).toEqual({ current: [ordinary], older: [ordinary] }))
  // An earlier check ending behind the held lane would end the wait these schedules start.
  const { drain } = current.host.queued
  await eventually(() => expect(drain.checking.has(SESSION)).toBe(false))

  const lane = Promise.withResolvers<void>()
  const held = current.host.serialize(SESSION, () => lane.promise)
  drain.schedule(SESSION)
  const { sessions } = current.host.collaboratorsForTests()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: another handle on the same journal, as a reopen gives.
  const reopened = Object.create(current.journal()) as ReturnType<typeof current.journal>
  sessions.set(SESSION, { ...sessions.get(SESSION)!, journal: reopened })
  drain.schedule(SESSION)
  await eventually(async () => expect(await current.drafts()).toHaveLength(1))
  // A Task joins no running turn, so the check leaves it waiting.
  await reopened.queuedMessages.insert({
    messageId: 'task',
    body: {
      ...hostTestMessage('task'),
      from: {
        kind: 'agent',
        senders: [],
        orchestration: { message: 'task', runId: 'run-1', taskId: 'task-1', dispatchId: 'd-1' }
      }
    },
    unattended: true,
    deliveryMode: 'queue'
  })
  // Left out while the check is due.
  await eventually(async () => expect(await current.drafts()).toHaveLength(1))

  lane.resolve()
  await held
  await eventually(() =>
    expect(shown).toEqual({ current: [ordinary, 'task'], older: [ordinary, 'task'] })
  )
})

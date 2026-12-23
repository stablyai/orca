import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { QueuedMessageNotConsumableError } from '../../../agent-session-journal/queued-messages/queued-message-consume-error'
import { agentSessionRefusalNotice } from '../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { BotFailureError } from '../../../../../shared/bots/bot-failure-copy'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'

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

async function runningTurn(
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
  return current
}

function texts(current: QueuedMessageTestRig): string[] {
  return current.dispatch.mock.calls.flatMap(([{ body }]) =>
    body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  )
}

/** The agent reaches its next step and takes in everything handed to it so far. */
async function readEverything(current: QueuedMessageTestRig): Promise<void> {
  for (const [{ clientMessageId }] of current.dispatch.mock.calls.slice(1)) {
    await current.settleAccepted(clientMessageId, clientMessageId)
  }
}

async function queue(current: QueuedMessageTestRig, text: string): Promise<string> {
  const sent = await current.send(text, 'queue-if-active').result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error(`expected ${text} to queue`)
  }
  return sent.value.queued.messageId
}

it('hands over a steer waiting behind unread mail before a later card Sent now', async () => {
  const current = await runningTurn()
  await current.send('mail', 'queue-if-active', { internal: true, from: MAIL }).result
  await eventually(() => expect(texts(current)).toContain('mail'))
  await current.send('stop').result
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toContain('next'))
  await readEverything(current)
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'mail', 'stop', 'next']))
  expect(await current.drafts()).toEqual([])
})

it('hands over a steer waiting behind an unread steer before a later card Sent now', async () => {
  const current = await runningTurn()
  await current.send('first').result
  await eventually(() => expect(texts(current)).toContain('first'))
  await current.send('second').result
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toContain('next'))
  await readEverything(current)
  await eventually(() =>
    expect(texts(current)).toEqual(['work on this', 'first', 'second', 'next'])
  )
})

it('leaves an earlier ordinary card queued when a later card is Sent now', async () => {
  const current = await runningTurn()
  const earlier = await queue(current, 'earlier')
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toEqual(['work on this', 'next']))
  expect(await current.drafts()).toEqual([{ messageId: earlier, state: 'waiting' }])
})

it('leaves mail queued ahead of a Send now and still sends the pressed card when that mail is unavailable', async () => {
  let unavailable = false
  const current = await runningTurn({
    hostDeps: { queuedAgentMessageOwed: () => (unavailable ? 'unavailable' : 'owed') }
  })
  await current.send('first').result
  await eventually(() => expect(texts(current)).toContain('first'))
  await current.send('mail', undefined, { from: MAIL }).result
  const [waiting] = await current.drafts()
  unavailable = true
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toContain('next'))
  expect(texts(current)).not.toContain('mail')
  expect(await current.drafts()).toEqual([{ messageId: waiting.messageId, state: 'waiting' }])
})

/** A running turn whose guard passes the card named `refused.id` at the Send's first check and
 *  refuses it at its own hand-off with what `refusal` makes, as the bot group guard throws once its
 *  turn ended in between, or as when the card changed; steers ahead of it pass. */
async function refusingPressedCard(
  refusal: (id: string) => Error = (id) => new QueuedMessageNotConsumableError(id, 'waiting')
): Promise<{
  current: QueuedMessageTestRig
  refused: { id?: string }
}> {
  const refused: { id?: string } = {}
  let asked = 0
  const current = await runningTurn({
    hostDeps: {
      assertQueuedMessageAllowed: (_session, id, quiet) => {
        if (!quiet && id === refused.id && ++asked > 1) {
          throw refusal(id)
        }
      }
    }
  })
  return { current, refused }
}

it.each([
  [
    "the bot group guard's refusal",
    () => new BotFailureError('groupTurnInactive'),
    "Some earlier queued messages were sent, but this one wasn't. This group request or member is no longer active."
  ],
  [
    'a card that changed',
    (id: string) => new QueuedMessageNotConsumableError(id, 'waiting'),
    "Some earlier queued messages were sent, but this one wasn't. Try again."
  ]
] as const)(
  'says the earlier steers went when the pressed card meets %s after them',
  async (_n, refusal, notice) => {
    const { current, refused } = await refusingPressedCard(refusal)
    await current.send('first').result
    await eventually(() => expect(texts(current)).toContain('first'))
    await current.send('second').result
    const next = await queue(current, 'next')
    // Its first check passes; only its hand-off, after the steer, is refused.
    refused.id = next
    const result = await current.sendNow(next)
    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'earlierQueuedMessagesSent' }
      }
    })
    await eventually(() => expect(texts(current)).toContain('second'))
    expect(texts(current)).not.toContain('next')
    if (result.ok) {
      throw new Error('expected a refusal')
    }
    expect(agentSessionRefusalNotice(result.refusal, 'send')).toBe(notice)
  }
)

it('says the earlier steers went and removes pressed mail no longer owed at its hand-off', async () => {
  // Owed at the Send's first check, stale once a steer ahead of it went: the queue's own drain asks
  // too, so the answer follows what was handed over, never how often it was asked.
  let pressed = false
  let steerWent = false
  const current = await runningTurn({
    hostDeps: {
      queuedAgentMessageOwed: () => (steerWent ? 'stale' : 'owed'),
      onMessageAdmitted: () => {
        steerWent ||= pressed
      }
    }
  })
  await current.send('first').result
  await eventually(() => expect(texts(current)).toContain('first'))
  await current.send('second').result
  await current.send('mail', undefined, { from: MAIL }).result
  const mail = (await current.drafts()).at(-1)!.messageId
  pressed = true
  const result = await current.sendNow(mail)
  expect(result).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'earlierQueuedMessagesSent', queuedCardRefusal: 'continuationSuperseded' }
    }
  })
  await eventually(() => expect(texts(current)).toContain('second'))
  expect(texts(current)).not.toContain('mail')
  expect((await current.drafts()).map((draft) => draft.messageId)).not.toContain(mail)
  if (result.ok) {
    throw new Error('expected a refusal')
  }
  expect(agentSessionRefusalNotice(result.refusal, 'send')).toBe(
    "Some earlier queued messages were sent, but this one wasn't. It no longer applies, so it was removed."
  )
})

it('says the earlier steers went and keeps the rest queued when a steer ahead of them breaks', async () => {
  // The queue's own drain asks the same guard, so the test reads what was handed over, never how
  // often the guard was asked.
  const broken: { id?: string } = {}
  const current = await runningTurn({
    hostDeps: {
      assertQueuedMessageAllowed: (_session, id) => {
        if (id === broken.id) {
          throw new Error('the guard broke')
        }
      }
    }
  })
  await current.send('first').result
  await eventually(() => expect(texts(current)).toContain('first'))
  await current.send('second').result
  await current.send('third').result
  const waiting = (await current.drafts()).map((draft) => draft.messageId)
  expect(waiting).toHaveLength(2)
  const third = waiting[1]
  const next = await queue(current, 'next')
  // The first steer ahead of the Send goes; the second breaks at its hand-off.
  broken.id = third
  const result = await current.sendNow(next)
  expect(result).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'earlierQueuedMessagesSent' }
    }
  })
  await eventually(() => expect(texts(current)).toContain('second'))
  expect(texts(current)).not.toContain('third')
  expect(texts(current)).not.toContain('next')
  expect(await current.drafts()).toEqual([
    { messageId: third, state: 'waiting' },
    { messageId: next, state: 'waiting' }
  ])
})

it('keeps the plain notice when the pressed card is refused with no steer ahead of it', async () => {
  const { current, refused } = await refusingPressedCard()
  const next = await queue(current, 'next')
  refused.id = next
  const result = await current.sendNow(next)
  expect(result).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  if (result.ok) {
    throw new Error('expected a refusal')
  }
  expect(result.refusal.details?.reason).toBeUndefined()
  expect(agentSessionRefusalNotice(result.refusal, 'send')).toBe('Your message was not sent.')
  expect(texts(current)).not.toContain('next')
})

it('hands over no steer ahead of a Send that an update turns away', async () => {
  const current = await runningTurn()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  try {
    await current.send('first').result
    await eventually(() => expect(texts(current)).toContain('first'))
    await current.send('second').result
    const next = await queue(current, 'next')
    admission.close(60_000, 'update')

    expect(await current.sendNow(next)).toMatchObject({
      ok: false,
      refusal: { code: 'execution_owner_reconciling' }
    })
    expect(texts(current)).toEqual(['work on this', 'first'])
    expect((await current.drafts()).map((draft) => draft.state)).toEqual(['waiting', 'waiting'])
  } finally {
    admission.close(0, 'update')
  }
})

it('stops handing over steers once an update closes partway through a Send', async () => {
  const admission = new TerminalUpdateAdmission()
  let pressed = false
  const current = await runningTurn({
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
    await current.send('first').result
    await eventually(() => expect(texts(current)).toContain('first'))
    await current.send('second').result
    await current.send('third').result
    const next = await queue(current, 'next')
    pressed = true

    expect(await current.sendNow(next)).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'earlierQueuedMessagesSent' } }
    })
    await eventually(() => expect(texts(current)).toContain('second'))
    expect(texts(current)).not.toContain('third')
    expect(texts(current)).not.toContain('next')
    expect((await current.drafts()).map((draft) => draft.state)).toEqual(['waiting', 'waiting'])
  } finally {
    admission.close(0, 'update')
  }
})

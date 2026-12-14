import { afterEach, expect, it } from 'vitest'
import { QueuedMessageNotOwedError } from '../../../agent-session-journal/queued-messages/queued-message-consume-error'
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

it('withdraws only a steer that went stale ahead of a Send now and still sends the pressed card', async () => {
  let stale = ''
  const current = await runningTurn({
    hostDeps: {
      assertQueuedMessageAllowed: (_session, messageId) => {
        if (messageId === stale) {
          throw new QueuedMessageNotOwedError(messageId, 'stale')
        }
      }
    }
  })
  await current.send('first').result
  await eventually(() => expect(texts(current)).toContain('first'))
  await current.send('second').result
  const [waiting] = await current.drafts()
  stale = waiting.messageId
  const next = await queue(current, 'next')

  expect(await current.sendNow(next)).toMatchObject({ ok: true })
  await eventually(() => expect(texts(current)).toContain('next'))
  expect(texts(current)).not.toContain('second')
  expect(await current.drafts()).toEqual([])
})

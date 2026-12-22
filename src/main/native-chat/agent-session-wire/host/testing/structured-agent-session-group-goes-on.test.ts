import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// A one-person chat's follow-ups stay held: structured-agent-session-agent-mail-after-failure.test.ts.
vi.mock('./structured-agent-session-host-test-data.test-fixture', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  HOST_TEST_SESSION: 'bot-group-member-scout'
}))

let rig: QueuedMessageTestRig
afterEach(() => rig.dispose())

const journal = () => rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal

const turnIdentity = (id: string) =>
  ({ provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 }) as const

async function turn(id: string, end?: 'failure', limitedUntil?: number) {
  if (limitedUntil !== undefined) {
    const turnItemId = agentJournalItemKey(turnIdentity(id))
    await journal().appendItem(
      { provider: 'orca', clientMessageId: `limit-of-${id}` },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: limitedUntil } }),
          { surface: 'row' }
        )
      },
      { fence: 1, turnScope: { kind: 'turn', turnItemId } }
    )
  }
  await journal().appendItem(
    turnIdentity(id),
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(end
        ? { state: 'completed', outcome: end, completedAt: HOST_TEST_NOW }
        : { state: 'running' })
    },
    {
      fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

async function queue(text: string): Promise<string> {
  const result = await rig.send(text, 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected ${text} to queue, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

async function workingWithTwoWaiting() {
  rig = await createQueuedMessageTestRig()
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await turn(working)
  return { working, first: await queue('first'), second: await queue('second') }
}

it('runs a group’s waiting messages in order, each once, while every answer fails', async () => {
  const { working, first, second } = await workingWithTwoWaiting()
  await turn(working, 'failure')
  for (const card of [first, second]) {
    await eventually(async () => expect((await rig.handoff(card))?.handedOverAt).toBeDefined())
    const { clientMessageId } = (await rig.handoff(card))!
    if (card === first) {
      expect(await rig.handoff(second)).toBeUndefined()
    }
    await rig.settleAccepted(clientMessageId, card)
    await turn(clientMessageId)
    await turn(clientMessageId, 'failure')
  }
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
  expect(await rig.queuePause()).toBeNull()
})

it('keeps a group’s waiting message until its usage limit ends', async () => {
  const { working, first } = await workingWithTwoWaiting()
  await turn(working, 'failure', HOST_TEST_NOW + 60_000)
  expect(await rig.queuePause()).toEqual({ reason: 'failed' })
  expect(await rig.handoff(first)).toBeUndefined()
})

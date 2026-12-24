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

async function turn(id: string, end?: 'failure' | 'success', limitedUntil?: number | null) {
  const fence = rig.store.requireWritableRecord(SESSION).lease.runtimeFence
  if (limitedUntil !== undefined) {
    const turnItemId = agentJournalItemKey(turnIdentity(id))
    await journal().appendItem(
      { provider: 'orca', clientMessageId: `limit-of-${id}` },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: limitedUntil === null ? {} : { resetsAt: limitedUntil }
          }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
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
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

async function queue(text: string): Promise<string> {
  const result = await rig.send(text, 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected ${text} to queue, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

/** A limited or restarted agent starts afresh for its next message. */
const handed = (check: () => Promise<void> | void) =>
  eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    await check()
  })

/** Orca's own continue of a cut answer, which the host sends for nobody, runs before all else. */
async function orcaCarriesOn(before: readonly string[]) {
  const { id, result } = rig.send('Continue where you left off.', undefined, { internal: true })
  expect(await result).toMatchObject({ ok: true })
  await handed(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  expect(rig.dispatch.mock.calls[1][0].clientMessageId).toBe(id)
  expect(await waiting()).toEqual(before)
  await rig.settleAccepted(id, 'carried-on')
  await turn(id)
  await turn(id, 'success')
}

const waiting = async () => (await rig.drafts()).map(({ messageId }) => messageId)

/** Takes each expected message as its own turn, in order, with nothing overtaking it. */
async function runsInOrder(cards: readonly string[], end?: 'failure', limit?: null) {
  for (const [at, card] of cards.entries()) {
    await handed(async () => expect((await rig.handoff(card))?.handedOverAt).toBeDefined())
    expect(await waiting()).toEqual(cards.slice(at + 1))
    const { clientMessageId } = (await rig.handoff(card))!
    await rig.settleAccepted(clientMessageId, card)
    await turn(clientMessageId)
    await turn(clientMessageId, end ?? 'success', limit)
  }
}

async function workingWithTwoWaiting(
  options: Parameters<typeof createQueuedMessageTestRig>[0] = {}
) {
  rig = await createQueuedMessageTestRig({ restartable: true, ...options })
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await turn(working)
  return { working, first: await queue('first'), second: await queue('second') }
}

it('runs a group’s waiting messages in order, each once, while every answer fails', async () => {
  const { working, first, second } = await workingWithTwoWaiting()
  await turn(working, 'failure')
  await runsInOrder([first, second], 'failure')
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
  expect(await rig.queuePause()).toBeNull()
})

it('keeps a group’s messages, new ones too, behind the answer a usage limit cut', async () => {
  const { working, first, second } = await workingWithTwoWaiting()
  await turn(working, 'failure', HOST_TEST_NOW + 60_000)
  const third = await queue('third')
  expect(await waiting()).toEqual([first, second, third])
  await orcaCarriesOn([first, second, third])
  await runsInOrder([first, second, third])
})

it('runs a group’s waiting messages once each when a usage limit gives no time', async () => {
  const { working, first, second } = await workingWithTwoWaiting()
  await turn(working, 'failure', null)
  await runsInOrder([first, second], 'failure', null)
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
})

it.each([true, false])(
  'goes on after a restart with what waited, after the cut answer when Orca carries it on: %s',
  async (continues) => {
    const pass = Promise.withResolvers<void>()
    const { first, second } = await workingWithTwoWaiting({
      hostDeps: { restartContinued: () => pass.promise }
    })
    await rig.restartHostProcess()
    const third = await queue('third')
    expect(await waiting()).toEqual([first, second, third])
    if (continues) {
      await orcaCarriesOn([first, second, third])
    }
    pass.resolve()
    await runsInOrder([first, second, third])
  }
)

it.each([
  { blocked: 'the agent cannot start', asleep: false, afterReset: 20_000 },
  { blocked: 'the continue never comes', asleep: true, afterReset: 11 * 60_000 }
])('stops waiting for a continue when $blocked', async ({ asleep, afterReset }) => {
  let now = HOST_TEST_NOW
  const { working, first, second } = await workingWithTwoWaiting({
    now: () => now,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => asleep,
      subscribe: () => () => {}
    }
  })
  await rig.store.setSessionTabVisibility(SESSION, true)
  await turn(working, 'failure', HOST_TEST_NOW + 60_000)
  await rig.host.usageLimitContinue.tick()
  expect(await waiting()).toEqual([first, second])
  if (!asleep) {
    rig.failNextStart(new Error('the command did not start'))
  }
  now = HOST_TEST_NOW + 60_000 + afterReset
  await rig.host.usageLimitContinue.tick()
  await runsInOrder([first, second])
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
})

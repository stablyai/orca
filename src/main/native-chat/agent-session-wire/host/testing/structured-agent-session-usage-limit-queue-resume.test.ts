import { afterEach, expect, it } from 'vitest'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** Handed to the agent, proving the replacement start a send after a usage limit begins. */
async function handedOver(
  current: QueuedMessageTestRig,
  read: () => Promise<{ handedOverAt?: number } | undefined>
): Promise<void> {
  await eventually(async () => {
    if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      await current.proveStart()
    }
    expect((await read())?.handedOverAt).toBeDefined()
  })
}

async function limitedChatWithQueuedMail() {
  let clock = NOW
  let witness = 'account-a'
  // The next send after a usage limit replaces the idle agent, so its start must be provable.
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => witness
    }
  })
  const current = rig
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const { journal } = await current.host.conversation(SESSION)
  const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the usage-limited turn')
  }
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  return {
    current,
    journal,
    card: mail.value.queued.messageId,
    setClock: (at: number) => {
      clock = at
    },
    moveAccount: () => {
      witness = 'account-b'
    }
  }
}

it('keeps a usage-limited queue held on Resume until the limit resets', async () => {
  const { current, card, setClock } = await limitedChatWithQueuedMail()
  const operationId = hostTestOperationId()
  const refused = await current.resume(operationId)
  expect(refused).toMatchObject({ ok: true, value: { resumed: false } })
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  expect(await current.handoff(card)).toBeUndefined()

  setClock(RESET + 1)
  // The refused operation replays as refused; only a new Resume asks again.
  expect(await current.resume(operationId)).toMatchObject({
    ok: true,
    value: { resumed: false }
  })
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await handedOver(current, () => current.handoff(card))
})

it('leaves the usage-limit pause to a send on its way, and keeps it when that send is refused', async () => {
  const { current, card, setClock } = await limitedChatWithQueuedMail()
  setClock(RESET + 1)
  const direct = current.send('try again now')
  await direct.result
  await handedOver(current, () => current.submission(direct.id))
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: false } })
  await current.settleRejected(direct.id, 'usage limit reached')
  await eventually(async () => expect(await current.queuePause()).toEqual({ reason: 'failed' }))
  expect(await current.handoff(card)).toBeUndefined()
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await handedOver(current, () => current.handoff(card))
})

it("refuses when the chat's account moves during Resume's last pause read", async () => {
  const { current, journal, card, setClock, moveAccount } = await limitedChatWithQueuedMail()
  setClock(RESET + 1)
  const queue = journal.queuedMessages
  const pauses = queue.pauses.bind(queue)
  let reads = 0
  // The guard reads pauses once, then the writer reads them last, right before its tombstone.
  queue.pauses = async () => {
    const read = await pauses()
    reads += 1
    if (reads === 2) {
      moveAccount()
    }
    return read
  }
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: false } })
  queue.pauses = pauses
  expect(reads).toBe(2)
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  expect(await current.handoff(card)).toBeUndefined()
  // A new Resume attributes the moved account and decides again.
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await handedOver(current, () => current.handoff(card))
})

it('refuses when the account moves while the Resume waits in the writer lane', async () => {
  const { current, journal, card, setClock, moveAccount } = await limitedChatWithQueuedMail()
  setClock(RESET + 1)
  const write = journal.write.bind(journal)
  // The pre-write check has passed by the time the tombstone is handed to the writer.
  journal.write = (operation, prepare) => {
    if (operation.kind === 'queue-resume') {
      moveAccount()
    }
    return write(operation, prepare)
  }
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: false } })
  journal.write = write
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  expect(await current.handoff(card)).toBeUndefined()
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await handedOver(current, () => current.handoff(card))
})

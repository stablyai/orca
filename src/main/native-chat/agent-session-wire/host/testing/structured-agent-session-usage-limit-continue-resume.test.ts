import { afterEach, expect, it } from 'vitest'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A visible, usage-limited chat with auto-continue on and its reset ahead. */
async function waitingChat() {
  let clock = NOW
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET
  })
  const cut = (await journal.reads.usageLimitCut())!
  return {
    host,
    cut,
    advancePastReset: () => {
      clock = RESET + 20_000
    },
    continuations: async () =>
      (await journal.reads.pendingSubmissions()).map(({ origin }) => origin)
  }
}

it('turns automatic continue back on for a cut the person cancelled', async () => {
  const { host, cut } = await waitingChat()
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })

  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })

  await host.usageLimitContinue.resume({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  // The clock turns the same cut back on: the host schedules it again.
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
})

it('sends the continue after the reset once the cancel was withdrawn', async () => {
  const { host, cut, advancePastReset, continuations } = await waitingChat()
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  advancePastReset()
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])

  await host.usageLimitContinue.resume({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['host'])
})

it('withdraws a cancel even when this host has no cached cut', async () => {
  const { host, cut } = await waitingChat()
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })

  // A restarted host has no cached cut and the tab is hidden, so only the journal knows it.
  await host.setSessionTabVisibility(SESSION, false)
  rig!.crashRestartHostProcess()
  const restarted = rig!.host
  await expect(restarted.readUsageLimitContinue(SESSION)).resolves.toBeUndefined()

  await restarted.usageLimitContinue.resume({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  // The read reached the journal and applied: a resume over an unread cut would leave it cancelled.
  expect(rig!.store.getRecord(SESSION)?.usageLimitContinueCancel).toBeUndefined()
})

it('never withdraws a cancel of a different cut', async () => {
  const { host, cut, advancePastReset, continuations } = await waitingChat()
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  advancePastReset()
  // Resuming with another identity does not know this cut, so nothing is turned back on.
  await host.usageLimitContinue.resume({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET + 1
  })
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])
})

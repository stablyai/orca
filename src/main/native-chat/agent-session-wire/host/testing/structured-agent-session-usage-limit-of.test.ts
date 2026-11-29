import { afterEach, expect, it } from 'vitest'
import { usageLimitOf } from '../../recovery/structured-agent-session-host-background'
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

const RESET = NOW + 60 * 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

// A per-thread bot chat runs with no tab; once its turn ends the idle sweep closes it, which drops
// its published status. Its usage limit must still read the same once the sweep has its journal.
it("reads a tabless chat's usage limit after an idle close, once the sweep reads its journal", async () => {
  rig = await createQueuedMessageTestRig({
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await host.setSessionTabVisibility(SESSION, false, undefined, { background: true })
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  host.collaboratorsForTests().clientDelivery.publishStatus(SESSION)
  const agent = store.getRecord(SESSION)!.provider
  await eventually(() =>
    expect(host.readStatusSummary(SESSION)?.usageLimitContinue?.resetsAt).toBe(RESET)
  )
  // Published, but not yet attributed to the account it hit: nothing is said.
  expect(usageLimitOf(host, SESSION)).toBeNull()
  await host.usageLimitContinue.tick()
  expect(usageLimitOf(host, SESSION)).toEqual({ agent, resetsAt: RESET })

  await host.releaseIdleSession(SESSION, true)
  expect(host.hasSession(SESSION)).toBe(false)
  expect(host.readStatusSummary(SESSION)).toBeUndefined()
  // Until the sweep reads it, nothing is known: never a different cut.
  expect(usageLimitOf(host, SESSION)).toBeNull()
  await host.usageLimitContinue.tick()
  expect(usageLimitOf(host, SESSION)).toEqual({ agent, resetsAt: RESET })
})

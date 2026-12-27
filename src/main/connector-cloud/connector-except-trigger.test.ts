import { describe, expect, it, vi } from 'vitest'
import { ConnectorDelivery } from '../../shared/connectors/connector-cloud-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import { dispatchDelivery } from './connector-deliveries'
import { runTriggerDelivery } from './connector-triggers'
import { fakeSeam } from './fake-connector-seam.test-fixture'

const AUTOMATION: Pick<Automation, 'id' | 'bot' | 'on'> = {
  id: 'auto-1',
  bot: { botId: 'agent-1', runsIn: 'new', resultsTo: 'chat' },
  on: [
    {
      id: 'rule-1',
      source: 'linear',
      event: 'issue_moved',
      in: ['ENG'],
      from: ['user-sam', 'user-service'],
      exceptFrom: ['user-service']
    }
  ]
}

function deliveryFrom(actorId: string) {
  const parsed = ConnectorDelivery.parse({
    kind: 'trigger',
    deliveryId: `del-${actorId}`,
    expiresAt: 2_000_000,
    conversation: { source: 'linear', externalId: `trigger:${actorId}` },
    automationId: AUTOMATION.id,
    triggerId: 'rule-1',
    botId: 'agent-1',
    event: {
      key: `issue:1:${actorId}`,
      occurredAt: 1_000_000,
      actorId,
      place: 'ENG'
    }
  })
  if (parsed.kind !== 'trigger') {
    throw new Error('not a trigger delivery')
  }
  return parsed
}

describe('desktop trigger delivery exceptFrom re-check', () => {
  it('drops deliveries from an excepted actor and accepts other allowed actors', async () => {
    const run = vi.fn(async () => ({ id: 'run-1' }))
    const deps = {
      automations: [AUTOMATION],
      bots: [{ id: 'agent-1', github: null }],
      webhook: () => false,
      run
    }

    expect(await runTriggerDelivery(deps, deliveryFrom('user-service'))).toBe(false)
    expect(run).not.toHaveBeenCalled()

    expect(await runTriggerDelivery(deps, deliveryFrom('user-sam'))).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(
      'auto-1',
      expect.objectContaining({ source: 'linear', event: 'issue_moved', actorId: 'user-sam' })
    )
  })
})

it("marks a thread event's run with the account whose cloud brought it, so no other account gets its answer", async () => {
  const run = vi.fn(async () => ({ id: 'run-1' }))
  const deps = {
    automations: [AUTOMATION],
    bots: [{ id: 'agent-1', github: null }],
    webhook: () => false,
    run
  }
  const dispatched = dispatchDelivery(
    fakeSeam().seam,
    { account: 'user-a' },
    { runTrigger: (delivery) => runTriggerDelivery(deps, delivery) },
    { ...deliveryFrom('user-sam'), inThread: true },
    () => 60_000
  )
  await dispatched?.done
  expect(run).toHaveBeenCalledWith('auto-1', expect.objectContaining({ account: 'user-a' }))
})

import { describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { FleetTriggerFact } from '../../../shared/automation-fleet-triggers'
import { automationFleetSessionId } from './automation-fleet-caller'
import { runFleetSighting, type FleetTriggerRunDeps } from './fleet-trigger-runs'

function botAutomation(id: string, on: Automation['on']): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the fleet matcher reads.
  return {
    id,
    enabled: true,
    bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
    on
  } as Automation
}

const FINISHED: FleetTriggerFact = {
  event: 'worker_finished',
  key: 'worker_finished:dispatch-7',
  subject: 'worker:dispatch-7',
  host: 'build-box-1',
  pool: 'ci-pool',
  dispatchId: 'dispatch-7',
  occurredAt: 1_000,
  text: 'Worker dispatch-7 (acme-web) on build-box-1 finished.'
}

function deps(automations: Automation[]): FleetTriggerRunDeps & {
  runForEvent: ReturnType<typeof vi.fn>
} {
  return {
    automations: () => automations,
    runForEvent: vi.fn(() => Promise.resolve(null))
  }
}

describe('fleet triggers', () => {
  it('starts a bot automation whose rule names the host, and not one naming another host', () => {
    const d = deps([
      botAutomation('a-match', [
        { id: 'r1', source: 'fleet', event: 'worker_finished', hosts: ['Build-Box-1'] }
      ]),
      botAutomation('a-other', [
        { id: 'r2', source: 'fleet', event: 'worker_finished', hosts: ['build-box-2'] }
      ])
    ])
    runFleetSighting(d, { event: 'worker_finished', read: () => FINISHED })
    expect(d.runForEvent).toHaveBeenCalledTimes(1)
    expect(d.runForEvent).toHaveBeenCalledWith('a-match', {
      triggerId: 'r1',
      source: 'fleet',
      event: 'worker_finished',
      key: 'worker_finished:dispatch-7',
      subject: 'worker:dispatch-7',
      occurredAt: 1_000,
      place: 'build-box-1',
      text: 'Worker dispatch-7 (acme-web) on build-box-1 finished.'
    })
  })

  it("never starts an automation on an automation fleet run's worker", () => {
    const d = deps([
      botAutomation('a-self', [{ id: 'r1', source: 'fleet', event: 'worker_finished' }])
    ])
    const fact = { ...FINISHED, creatorSessionId: automationFleetSessionId('a-other') }
    runFleetSighting(d, { event: 'worker_finished', read: () => fact })
    expect(d.runForEvent).not.toHaveBeenCalled()
  })
})

import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { AutomationService } from '../automation-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import {
  AutomationRunRedeliveryError,
  automationRunRedeliveryEligible,
  redeliverAutomationRunResult
} from './automation-run-redelivery'

const BOT = makeTestBot({ name: 'Ada', chatSessionId: 'owner-home' })

function makeRun(overrides?: Partial<AutomationRun>): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gates read only these fields.
  return {
    id: 'run-1',
    automationId: 'auto-1',
    runNumber: 1,
    status: 'dispatch_failed',
    createdAt: 1,
    scheduledFor: 1,
    outputSnapshot: {
      format: 'plain_text',
      content: 'Report body',
      capturedAt: 1,
      truncated: false
    },
    ...overrides
  } as AutomationRun
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate throws before the runtime is touched.
const RUNTIME = {} as OrcaRuntimeService
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate throws before the service is touched.
const SERVICE = {} as Pick<AutomationService, 'markDispatchResult'>
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only automation.bot is read before the gates.
const AUTOMATION = { id: 'auto-1', bot: { botId: BOT.id } } as Automation

describe('automationRunRedeliveryEligible', () => {
  it('admits a failed delivery with a recorded result', () => {
    expect(
      automationRunRedeliveryEligible(
        makeRun({ delivery: { target: 'channel', state: 'failed', at: 1 } })
      )
    ).toBe(true)
  })

  it('refuses an unknown delivery unless the operator confirmed', () => {
    const run = makeRun({ delivery: { target: 'channel', state: 'unknown', at: 1 } })
    expect(automationRunRedeliveryEligible(run)).toBe(false)
    expect(automationRunRedeliveryEligible(run, { confirmUnknown: true })).toBe(true)
  })

  it('refuses sent, skipped, and empty deliveries', () => {
    expect(
      automationRunRedeliveryEligible(
        makeRun({ delivery: { target: 'channel', state: 'sent', at: 1 } })
      )
    ).toBe(false)
    expect(
      automationRunRedeliveryEligible(
        makeRun({ delivery: { target: 'none', state: 'skipped', at: 1 } })
      )
    ).toBe(false)
    expect(
      automationRunRedeliveryEligible(
        makeRun({
          outputSnapshot: null,
          delivery: { target: 'channel', state: 'failed', at: 1 }
        })
      )
    ).toBe(false)
  })
})

describe('redeliverAutomationRunResult gates', () => {
  it('rejects an unknown delivery without confirmation before posting', async () => {
    const run = makeRun({ delivery: { target: 'channel', state: 'unknown', at: 1 } })
    await expect(
      redeliverAutomationRunResult(RUNTIME, SERVICE, AUTOMATION, run, BOT)
    ).rejects.toBeInstanceOf(AutomationRunRedeliveryError)
    await expect(
      redeliverAutomationRunResult(RUNTIME, SERVICE, AUTOMATION, run, BOT)
    ).rejects.toThrow(/outcome is unknown/)
  })

  it('rejects a delivery that is not failed or confirmed-unknown', async () => {
    const run = makeRun({ delivery: { target: 'channel', state: 'sent', at: 1 } })
    await expect(
      redeliverAutomationRunResult(RUNTIME, SERVICE, AUTOMATION, run, BOT)
    ).rejects.toThrow(/no recorded failed delivery/)
  })

  it('rejects a run with no recorded result', async () => {
    const run = makeRun({
      outputSnapshot: null,
      delivery: { target: 'channel', state: 'failed', at: 1 }
    })
    await expect(
      redeliverAutomationRunResult(RUNTIME, SERVICE, AUTOMATION, run, BOT)
    ).rejects.toThrow(/no result to redeliver/)
  })
})

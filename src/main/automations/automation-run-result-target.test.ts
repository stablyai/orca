// A run records, once, that its final result was explicitly sent to Feishu: the result post and the
// DM mirror read that same record, so they never decide separately.
import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  readAutomationRunMessage,
  type AutomationRunMessage
} from '../../shared/automations/automation-run-message'
import { captureAutomationRunMessage } from './automation-run-message-capture'

const automation = (resultsTo: Automation['bot'] extends undefined ? never : string | object) =>
  ({
    id: 'auto-1',
    name: 'Nightly check',
    prompt: 'Nightly check: ',
    enabled: true,
    nextRunAt: null,
    updatedAt: 1,
    dtstart: 1,
    rrule: null,
    workspaceId: 'ws-1',
    bot: { botId: 'bot-scout', runsIn: 'chat', resultsTo: resultsTo as never, letBotReact: false }
  }) as unknown as Automation

const run = { id: 'run-1', trigger: 'scheduled' as const, scheduledFor: 1 }
const text = 'Nightly check: review the queue'

describe('a run’s explicit Feishu result target', () => {
  it('is recorded when the automation sends its result to Feishu', () => {
    const message = captureAutomationRunMessage(automation('feishu'), run, text, null)
    expect(message?.resultTarget).toEqual({ kind: 'feishu-owner-dm' })
  })

  it.each(['chat', 'none', 'thread'] as const)('is not recorded for resultsTo %s', (resultsTo) => {
    expect(captureAutomationRunMessage(automation(resultsTo), run, text, null)?.resultTarget).toBe(
      undefined
    )
  })

  it('survives a journal round-trip and stays absent on an older record', () => {
    const withTarget: AutomationRunMessage = {
      runId: 'run-1',
      automation: {
        id: 'auto-1',
        name: 'Nightly check',
        enabled: true,
        nextRunAt: 2,
        updatedAt: 1,
        dtstart: 1,
        rrule: 'FREQ=DAILY',
        workspaceId: 'ws-1'
      },
      trigger: 'scheduled',
      scheduledFor: 1,
      instructionsLength: 17,
      resultTarget: { kind: 'feishu-owner-dm' }
    }
    expect(readAutomationRunMessage(JSON.parse(JSON.stringify(withTarget)))?.resultTarget).toEqual({
      kind: 'feishu-owner-dm'
    })
    const { resultTarget: _dropped, ...older } = withTarget
    expect(readAutomationRunMessage(older)?.resultTarget).toBeUndefined()
    // A marker this build does not know is dropped, not the whole run.
    expect(
      readAutomationRunMessage({ ...withTarget, resultTarget: { kind: 'slack-thread' } })?.runId
    ).toBe('run-1')
  })
})

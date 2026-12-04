import { describe, expect, it } from 'vitest'
import { isOrchestrationTrigger } from '../../shared/automation-orchestration-triggers'
import {
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from './automation-event-trigger-spec'
import { formatAutomationTriggerOptions } from './automation-trigger-options'
import {
  describeOrchestrationTrigger,
  ORCHESTRATION_TRIGGER_OPTIONS
} from './automation-orchestration-trigger-spec'

describe('orchestration.worker_stopped trigger', () => {
  it('is listed in trigger-options with its dispatch filter', () => {
    const options = formatAutomationTriggerOptions()
    expect(options).toContain('orchestration.worker_stopped')
    expect(options).toContain('dispatch=<ids>')
    expect(formatAutomationTriggerOptions('orchestration')).toContain(ORCHESTRATION_TRIGGER_OPTIONS)
  })

  it('parses a dispatch list, trimmed, deduped and sorted', () => {
    const trigger = parseAutomationEventTrigger(
      'orchestration.worker_stopped dispatch=ctx_b,ctx_a,ctx_b'
    )
    expect(trigger).toMatchObject({
      source: 'orchestration',
      event: 'worker_stopped',
      dispatch: ['ctx_a', 'ctx_b']
    })
  })

  it('listens to every Dispatch without a filter', () => {
    const trigger = parseAutomationEventTrigger('orchestration.worker_stopped')
    expect(trigger).toMatchObject({ source: 'orchestration', event: 'worker_stopped' })
    expect('dispatch' in trigger).toBe(false)
  })

  it('round-trips through its --on spelling', () => {
    for (const spec of [
      'orchestration.worker_stopped',
      'orchestration.worker_stopped dispatch=ctx_a,ctx_b'
    ]) {
      const trigger = parseAutomationEventTrigger(spec)
      expect(parseAutomationEventTrigger(formatAutomationEventTrigger(trigger))).toEqual(trigger)
    }
  })

  it('keeps one id for one rule, so run history still names it after an edit', () => {
    const first = parseAutomationEventTrigger('orchestration.worker_stopped dispatch=ctx_a')
    const again = parseAutomationEventTrigger('orchestration.worker_stopped dispatch=ctx_a')
    const wider = parseAutomationEventTrigger('orchestration.worker_stopped')
    expect(again.id).toBe(first.id)
    expect(wider.id).not.toBe(first.id)
  })

  it('refuses unknown filters and a blank dispatch list', () => {
    expect(() =>
      parseAutomationEventTrigger('orchestration.worker_stopped project=x')
    ).toThrowError(/Unknown filter/)
    expect(() =>
      parseAutomationEventTrigger('orchestration.worker_stopped dispatch=')
    ).toThrowError(/dispatch=/)
    expect(() =>
      parseAutomationEventTrigger('orchestration.worker_stopped dispatch=" , "')
    ).toThrowError(/dispatch=/)
  })

  it('describes the rule with its Dispatches', () => {
    const trigger = parseAutomationEventTrigger('orchestration.worker_stopped dispatch=ctx_a')
    if (!isOrchestrationTrigger(trigger)) {
      throw new Error('expected an orchestration trigger')
    }
    expect(describeOrchestrationTrigger(trigger)).toContain('ctx_a')
    expect(describeOrchestrationTrigger(trigger)).toContain('without delivering')
  })
})

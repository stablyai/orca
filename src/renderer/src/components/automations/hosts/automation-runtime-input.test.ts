import { describe, expect, it } from 'vitest'
import type {
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import {
  toRuntimeAutomationCreateInput,
  toRuntimeAutomationUpdateInput
} from './automation-host-client'

describe('the runtime automation input', () => {
  it('sends a custom RRULE in uppercase so an older host parses it, and leaves cron alone', () => {
    const create: AutomationCreateInput = {
      name: 'Weekly',
      prompt: 'Report',
      agentId: 'claude',
      projectId: 'project',
      workspaceMode: 'new_per_run',
      timezone: 'UTC',
      rrule: 'freq=weekly;byday=mo,fr;byhour=9;byminute=0',
      dtstart: 0
    }
    expect(toRuntimeAutomationCreateInput(create).rrule).toBe(
      'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0'
    )
    expect(create.rrule).toBe('freq=weekly;byday=mo,fr;byhour=9;byminute=0')

    const update: AutomationUpdateInput = { rrule: 'freq=daily;byhour=9;byminute=0' }
    expect(toRuntimeAutomationUpdateInput(update).rrule).toBe('FREQ=DAILY;BYHOUR=9;BYMINUTE=0')
    expect(toRuntimeAutomationUpdateInput({ rrule: '0 9 * * mon' }).rrule).toBe('0 9 * * mon')
    expect(toRuntimeAutomationUpdateInput({ name: 'Renamed' })).not.toHaveProperty('rrule')
  })
})

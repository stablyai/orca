import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import { formatLocalTime } from '../output/local-time'
import { formatAutomationList, formatAutomationShow } from './automation-format'

const deadline = Date.UTC(2026, 10, 6, 17, 0, 0)
const merged = {
  id: 'on-test',
  source: 'github',
  event: 'pr_merged'
} as unknown as NonNullable<Automation['on']>[number]

function waitAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'automation-wait',
    name: 'Wait for PR',
    prompt: 'check the pull request',
    precheck: null,
    agentId: 'codex',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=0;BYMINUTE=0',
    dtstart: Date.UTC(9999, 0, 1),
    enabled: true,
    nextRunAt: 0,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 0,
    createdAt: deadline - 60_000,
    updatedAt: deadline - 60_000,
    ...overrides
  } as unknown as Automation
}

describe('one-time wait deadlines in CLI output', () => {
  it('shows an event-or-deadline wait in the same local time as its reminder twin', () => {
    const local = formatLocalTime(deadline, true)
    const eventWait = waitAutomation({ once: { by: deadline }, on: [merged] })

    const reminderText = formatAutomationList({
      automations: [waitAutomation({ once: { by: deadline } })]
    })
    expect(reminderText).toContain(`runs once at ${local}`)

    const listText = formatAutomationList({ automations: [eventWait] })
    expect(listText).toContain(`runs once, on an event or at ${local}, whichever comes first`)
    expect(listText).not.toContain(new Date(deadline).toISOString())

    const showText = formatAutomationShow({ automation: eventWait })
    expect(showText).toContain(`once: runs once, on an event or at ${local}, whichever comes first`)
  })
})

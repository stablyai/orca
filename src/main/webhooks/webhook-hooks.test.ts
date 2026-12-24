import { describe, expect, it, vi } from 'vitest'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationEventTrigger,
  type AutomationWebhookTrigger
} from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import { dropWebhookRule } from './webhook-hooks'

const WEBHOOK_TRIGGER: AutomationWebhookTrigger = {
  id: 'webhook:wh_1',
  source: 'webhook',
  event: 'call',
  rev: 1
}

const createdAt = Date.UTC(2026, 11, 10, 9)
const webhookWait: Automation = {
  id: 'a1',
  name: 'Wait for the deploy hook',
  prompt: 'Check the deploy.',
  precheck: null,
  agentId: 'claude',
  projectId: '',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  baseBranch: null,
  reuseSession: false,
  rrule: EVENT_ONLY_SCHEDULE.rrule,
  dtstart: EVENT_ONLY_SCHEDULE.dtstart,
  timezone: 'UTC',
  enabled: true,
  nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt,
  updatedAt: createdAt,
  on: [WEBHOOK_TRIGGER]
}

function recordingWrites() {
  return {
    setTriggers: vi.fn<(id: string, on: AutomationEventTrigger[]) => void>(),
    remove: vi.fn<(id: string) => void>()
  }
}

describe('dropWebhookRule', () => {
  it('keeps a run-once wait with a deadline and clears its webhook trigger', () => {
    const writes = recordingWrites()

    dropWebhookRule({ ...webhookWait, once: { by: createdAt + 60 * 60 * 1000 } }, writes)

    expect(writes.setTriggers).toHaveBeenCalledWith('a1', [])
    expect(writes.remove).not.toHaveBeenCalled()
  })

  it('removes a run-once wait that only its webhook could start', () => {
    const writes = recordingWrites()

    dropWebhookRule({ ...webhookWait, once: {} }, writes)

    expect(writes.remove).toHaveBeenCalledWith('a1')
    expect(writes.setTriggers).not.toHaveBeenCalled()
  })
})

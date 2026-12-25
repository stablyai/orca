import { beforeEach, describe, expect, it } from 'vitest'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeBackgroundTaskStops } from '../structured/turns/claude-structured-control-actions'
import { ClaudeLiveSchedules } from './claude-live-schedules'

// Frame shapes captured from Claude Code 2.1.358.
const SESSION_ID = '69b0a05f-6fb2-403c-b6f9-d53567bbe16a'
let schedules: ClaudeLiveSchedules

beforeEach(() => {
  schedules = new ClaudeLiveSchedules()
})

function stopSparesTasks(
  capabilities = ['interrupt_cancel_queued_v1', 'lifecycle_wakeup_source_v1']
): boolean | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capability reads only these fields.
  const session = { capabilities, connection: {}, schedules } as unknown as ClaudeSession
  return claudeBackgroundTaskStops(new Map([['chat', session]]))('chat')?.turnStopSparesTasks
}

function call(id: string, name: string, input: object, parent: string | null = null): void {
  schedules.observe({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
    parent_tool_use_id: parent,
    session_id: SESSION_ID,
    uuid: `call-${id}`
  })
}

function result(id: string, content: string, extra: object): void {
  schedules.observe({
    type: 'user',
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content }] },
    parent_tool_use_id: null,
    session_id: SESSION_ID,
    uuid: `result-${id}`,
    ...extra
  })
}

function createCron(): void {
  call('toolu_1', 'CronCreate', { cron: '* * * * *', prompt: 'check CI', recurring: true })
  result('toolu_1', 'Scheduled recurring job f197da52 (Every minute).', {
    tool_use_result: {
      id: 'f197da52',
      humanSchedule: 'Every minute',
      recurring: true,
      durable: false,
      nextFireAt: 1798101028311.7002,
      maxAgeMs: 2592000000
    }
  })
}

function tick(wakeup_source: string): void {
  schedules.observe({
    type: 'command_lifecycle',
    command_uuid: '92af199f-f491-4a02-986a-ed2155934725',
    state: 'started',
    wakeup_source,
    session_id: SESSION_ID,
    uuid: 'lifecycle-1'
  })
}

describe('a turn Stop and Claude schedules', () => {
  it('spares tasks only while no cron is scheduled', () => {
    expect(stopSparesTasks()).toBe(true)
    createCron()
    tick('schedule_wakeup')
    expect(stopSparesTasks()).toBe(false)
    call('toolu_2', 'ScheduleWakeup', { stop: true })
    result('toolu_2', 'Loop stopped', {
      tool_use_result: {
        scheduledFor: 0,
        clampedDelaySeconds: 0,
        wasClamped: false,
        stopped: true,
        cancelledWakeups: 0
      }
    })
    expect(stopSparesTasks()).toBe(false)
    call('toolu_3', 'CronDelete', { id: 'f197da52' })
    result('toolu_3', 'Cancelled job f197da52.', { tool_use_result: { id: 'f197da52' } })
    expect(stopSparesTasks()).toBe(true)
  })
})

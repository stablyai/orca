import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeBackgroundTaskStops } from '../structured/turns/claude-structured-control-actions'
import { ClaudeBackgroundTaskTracker } from '../background-tasks/claude-background-task-tracker'
import { ClaudeLiveSchedules } from './claude-live-schedules'
import { adoptClaudeStartupSchedules } from './claude-startup-schedules'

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

describe('a schedule due soon, which holds off the idle stop', () => {
  const NOW = 1_798_100_000_000
  const MINUTE = 60_000

  function wake(scheduledFor: unknown): void {
    call('toolu_w', 'ScheduleWakeup', { delaySeconds: 3600, reason: 'r', prompt: '/loop' })
    result('toolu_w', 'Next wakeup scheduled.', { tool_use_result: { scheduledFor } })
  }

  it('holds a /loop wakeup for at most an hour before it is due and lapses after it', () => {
    wake(NOW)
    expect(schedules.dueSoon(NOW - 61 * MINUTE)).toBe(false)
    expect(schedules.dueSoon(NOW - 60 * MINUTE)).toBe(true)
    expect(schedules.dueSoon(NOW + 4 * MINUTE)).toBe(true)
    tick('loop_wakeup')
    expect(schedules.any).toBe(true)
    expect(schedules.dueSoon(NOW + 5 * MINUTE)).toBe(false)
  })

  it('lets go when the loop is stopped, the agent ends, or the time is unusable', () => {
    wake(NOW)
    call('toolu_s', 'ScheduleWakeup', { stop: true })
    result('toolu_s', 'Loop stopped', { tool_use_result: { scheduledFor: 0, stopped: true } })
    expect(schedules.dueSoon(NOW)).toBe(false)
    wake(NOW)
    call('toolu_0', 'ScheduleWakeup', { delaySeconds: 0, reason: 'done', prompt: '/loop' })
    result('toolu_0', 'Loop stopped', { tool_use_result: { scheduledFor: 0, stopped: true } })
    expect(schedules.any).toBe(false)
    expect(schedules.dueSoon(NOW)).toBe(false)
    wake(NOW)
    schedules.clear()
    expect(schedules.dueSoon(NOW)).toBe(false)
    for (const time of [undefined, null, String(NOW), 0, -1, Number.NaN, Infinity]) {
      wake(time)
      expect(schedules.dueSoon(NOW)).toBe(false)
    }
  })

  it('holds a one-shot cron until it is deleted, and never a recurring one', () => {
    createCron()
    expect(schedules.dueSoon(1798101028311)).toBe(false)
    call('toolu_one', 'CronCreate', { cron: '50 10 * * *', prompt: 'once', recurring: false })
    result('toolu_one', 'Scheduled one-shot task 82b5b9a0.', {
      tool_use_result: { id: '82b5b9a0', recurring: false, nextFireAt: NOW }
    })
    expect(schedules.dueSoon(NOW)).toBe(true)
    call('toolu_list_old', 'CronList', {})
    result('toolu_list_old', 'f197da52, 82b5b9a0', {
      tool_use_result: {
        jobs: [
          { id: 'f197da52', recurring: true },
          { id: '82b5b9a0', recurring: false }
        ]
      }
    })
    expect(schedules.dueSoon(NOW)).toBe(true)
    call('toolu_2', 'CronList', {})
    result('toolu_2', 'f197da52, 82b5b9a0', {
      tool_use_result: {
        jobs: [
          { id: 'f197da52', recurring: true, nextFireAt: NOW },
          { id: '82b5b9a0', nextFireAt: NOW }
        ]
      }
    })
    expect(schedules.dueSoon(NOW)).toBe(true)
    call('toolu_3', 'CronDelete', { id: '82b5b9a0' })
    result('toolu_3', 'Cancelled job 82b5b9a0.', { tool_use_result: { id: '82b5b9a0' } })
    expect(schedules.dueSoon(NOW)).toBe(false)
  })

  it('may still fire at any distance until a one-shot or wakeup is overdue, deleted or ended', () => {
    createCron()
    expect(schedules.mayStillFire(NOW)).toBe(true)
    call('toolu_2', 'CronDelete', { id: 'f197da52' })
    result('toolu_2', 'Cancelled job f197da52.', { tool_use_result: { id: 'f197da52' } })
    expect(schedules.mayStillFire(NOW)).toBe(false)

    wake(NOW)
    expect(schedules.mayStillFire(NOW + 4 * MINUTE)).toBe(true)
    expect(schedules.mayStillFire(NOW + 5 * MINUTE)).toBe(false)

    call('toolu_one', 'CronCreate', { cron: '50 10 * * *', prompt: 'once', recurring: false })
    result('toolu_one', 'Scheduled one-shot task 82b5b9a0.', {
      tool_use_result: { id: '82b5b9a0', recurring: false, nextFireAt: NOW + 180 * MINUTE }
    })
    expect(schedules.mayStillFire(NOW + 5 * MINUTE)).toBe(true)
    expect(schedules.mayStillFire(NOW + 185 * MINUTE)).toBe(false)
    expect(schedules.any).toBe(true)
    schedules.clear()
    expect(schedules.mayStillFire(NOW)).toBe(false)
  })

  it('may still fire in a resumed agent until it lists its schedules', () => {
    schedules = new ClaudeLiveSchedules(true)
    expect(schedules.mayStillFire(NOW)).toBe(true)
    expect(schedules.any).toBe(false)
    expect(schedules.dueSoon(NOW)).toBe(false)
    wake(NOW)
    expect(schedules.mayStillFire(NOW + 5 * MINUTE)).toBe(true)
    call('toolu_list', 'CronList', {})
    result('toolu_list', 'No scheduled jobs.', { tool_use_result: { jobs: [] } })
    expect(schedules.mayStillFire(NOW)).toBe(true)
    expect(schedules.mayStillFire(NOW + 5 * MINUTE)).toBe(false)
  })
})

// Losing any of these would stop a Claude whose timer then never fires.
describe('the schedules a resumed or kept agent starts with', () => {
  const NOW = 1_798_100_000_000
  const MINUTE = 60_000

  async function start(
    list: unknown,
    savedFile?: string,
    kept?: () => Promise<unknown>,
    backgroundTasks = new ClaudeBackgroundTaskTracker()
  ) {
    const cwd = await mkdtemp(join(tmpdir(), 'claude-startup-schedules-'))
    try {
      if (savedFile !== undefined) {
        await mkdir(join(cwd, '.claude'))
        await writeFile(join(cwd, '.claude', 'scheduled_tasks.json'), savedFile)
      }
      schedules = new ClaudeLiveSchedules(true)
      const connection = {
        initializationResult: async () => ({ work_in_flight: { session_cron_list: list } }),
        ...(kept ? { kept: { reinitialize: kept } } : {})
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption reads only these session fields.
      const session = {
        backgroundTasks,
        connection,
        schedules,
        initialization: { cwd }
      } as unknown as ClaudeSession
      await adoptClaudeStartupSchedules(session)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }

  it('releases the agent only when Claude lists no timer and the folder saved none', async () => {
    await start([])
    expect(schedules.mayStillFire(NOW)).toBe(false)
    await start([], '{"tasks":[]}')
    expect(schedules.mayStillFire(NOW)).toBe(false)
    // Claude lists no saved job, and runs one made before /clear or by another chat in the folder.
    await start([], '{"tasks":[{"id":"2ac0d4c9","createdBySessionId":"another-chat"}]}')
    expect(schedules.mayStillFire(NOW)).toBe(true)
    await start([], '{not json')
    expect(schedules.mayStillFire(NOW)).toBe(true)
    // An older Claude reports no list.
    await start(undefined)
    expect(schedules.mayStillFire(NOW)).toBe(true)
  })

  it('holds a listed one-shot or loop until it is over, and any other entry for good', async () => {
    const next_fire_at = NOW + 30 * MINUTE
    for (const entry of [
      { id: 'c294487b', recurring: false, next_fire_at },
      { id: 'c0f2f16e', recurring: false, loop: true, next_fire_at }
    ]) {
      await start([entry])
      expect(schedules.dueSoon(NOW)).toBe(true)
      expect(stopSparesTasks()).toBe(false)
      expect(schedules.mayStillFire(NOW + 35 * MINUTE)).toBe(false)
    }
    for (const entry of [
      { id: 'bafb000c', recurring: true, next_fire_at },
      { id: 'b0b6066e', recurring: true, loop: true, next_fire_at },
      { id: 'later-shape', next_fire_at },
      'later-shape'
    ]) {
      await start([entry])
      expect(schedules.mayStillFire(NOW + 35 * MINUTE)).toBe(true)
    }
  })

  it("asks a kept agent again, never trusting its first app's answer", async () => {
    await start([], undefined, async () => ({
      work_in_flight: { session_cron_list: [{ id: 'bafb000c', recurring: true }] }
    }))
    expect(schedules.mayStillFire(NOW)).toBe(true)
    await start([], undefined, async () => {
      throw new Error('request timed out')
    })
    expect(schedules.mayStillFire(NOW)).toBe(true)
    await start([{ id: 'bafb000c', recurring: true }], undefined, async () => ({
      work_in_flight: { session_cron_list: [] }
    }))
    expect(schedules.mayStillFire(NOW)).toBe(false)
  })

  it('keeps a kept agent whose subagent may still be making a timer', async () => {
    const working = new ClaudeBackgroundTaskTracker()
    working.restate([
      {
        type: 'system',
        subtype: 'task_started',
        task_id: 'a1',
        task_type: 'local_agent',
        is_backgrounded: true,
        status: 'running'
      }
    ])
    const none = async () => ({ work_in_flight: { session_cron_list: [] } })
    await start([], undefined, none, working)
    expect(schedules.mayStillFire(NOW)).toBe(true)
  })
})

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import * as telemetryClient from '../../telemetry/client'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { openClaudeStructuredSession } from '../structured/startup/claude-structured-session-open'
import { createClaudeStartupOutcome } from '../structured/startup/claude-structured-startup-outcome'
import { createClaudeInitProof } from '../structured/startup/claude-structured-init-proof'
import { ClaudeSlashCommandCatalog } from '../command-catalog/claude-slash-command-catalog'
import { ClaudeBackgroundTaskTracker } from '../background-tasks/claude-background-task-tracker'
import { ClaudeChildWorkDecoder } from './claude-child-work-decoder'
import { claudeBackgroundTaskStops } from '../structured/turns/claude-structured-control-actions'
import { ClaudeLiveSchedules } from './claude-live-schedules'
import { readSavedClaudeSchedules } from './claude-saved-schedules'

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

describe('adopting Claude startup schedule lists', () => {
  const NOW = 1_798_100_000_000
  const MINUTE = 60_000

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('settles empty, recurring, loop, one-shot, and older-CLI replies and ignores already-known schedules', () => {
    // Older Claude without session_cron_list keeps unknown state.
    schedules = new ClaudeLiveSchedules(true)
    expect(schedules.adopt({ claude_code_version: '2.1.332' })).toBe('not_reported')
    expect(schedules.mayStillFire(NOW)).toBe(true)
    expect(schedules.unknown).toBe(true)

    // Empty list clears unknown and lets Stop spare background tasks.
    expect(schedules.adopt({ work_in_flight: { session_cron_list: [] } })).toBe('none')
    expect(schedules.unknown).toBe(false)
    expect(schedules.mayStillFire(NOW)).toBe(false)
    expect(schedules.any).toBe(false)
    expect(stopSparesTasks()).toBe(true)

    // Already known: a later adopt is ignored.
    expect(
      schedules.adopt({
        work_in_flight: { session_cron_list: [{ id: 'late', recurring: true }] }
      })
    ).toBeNull()
    expect(schedules.any).toBe(false)

    // Recurring timer keeps worker alive and makes Stop end the whole agent.
    schedules = new ClaudeLiveSchedules(true)
    expect(
      schedules.adopt({
        work_in_flight: {
          session_cron_list: [{ id: 'bafb000c', recurring: true, next_fire_at: NOW + 10 * MINUTE }]
        }
      })
    ).toBe('has_timers')
    expect(schedules.mayStillFire(NOW)).toBe(true)
    expect(schedules.dueSoon(NOW)).toBe(false)
    expect(schedules.any).toBe(true)
    expect(stopSparesTasks()).toBe(false)

    // Loop wake-up holds within the hour and lapses after fire grace.
    schedules = new ClaudeLiveSchedules(true)
    expect(
      schedules.adopt({
        work_in_flight: {
          session_cron_list: [
            { id: 'c0f2f16e', recurring: false, loop: true, next_fire_at: NOW + 20 * MINUTE }
          ]
        }
      })
    ).toBe('has_timers')
    expect(schedules.dueSoon(NOW)).toBe(true)
    expect(schedules.mayStillFire(NOW + 24 * MINUTE)).toBe(true)
    expect(schedules.dueSoon(NOW + 25 * MINUTE)).toBe(false)
    expect(schedules.mayStillFire(NOW + 25 * MINUTE)).toBe(false)

    // One-time timer due within the hour holds dueSoon until overdue.
    schedules = new ClaudeLiveSchedules(true)
    expect(
      schedules.adopt({
        work_in_flight: {
          session_cron_list: [{ id: 'c294487b', recurring: false, next_fire_at: NOW + 30 * MINUTE }]
        }
      })
    ).toBe('has_timers')
    expect(schedules.dueSoon(NOW - 31 * MINUTE)).toBe(false)
    expect(schedules.dueSoon(NOW)).toBe(true)
    expect(schedules.dueSoon(NOW + 34 * MINUTE)).toBe(true)
    expect(schedules.dueSoon(NOW + 35 * MINUTE)).toBe(false)
    expect(schedules.mayStillFire(NOW + 35 * MINUTE)).toBe(false)
  })

  it('reads .claude/scheduled_tasks.json for this chat, ignores another chat, and stays unknown if unreadable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-saved-schedules-'))
    try {
      expect(await readSavedClaudeSchedules(dir, SESSION_ID)).toEqual([])

      await mkdir(join(dir, '.claude'), { recursive: true })
      const file = join(dir, '.claude', 'scheduled_tasks.json')
      await writeFile(
        file,
        JSON.stringify({
          tasks: [
            { id: '2ac0d4c9', cron: '17 3 5 1 *', prompt: 'ONCE', createdBySessionId: SESSION_ID },
            { id: 'other-1', cron: '0 9 * * *', prompt: 'OTHER', createdBySessionId: 'other-chat' }
          ]
        })
      )

      const mine = await readSavedClaudeSchedules(dir, SESSION_ID)
      expect(mine).toEqual(['2ac0d4c9'])
      schedules = new ClaudeLiveSchedules(true)
      expect(schedules.adopt({ work_in_flight: { session_cron_list: [] } }, mine)).toBe('saved_job')
      expect(schedules.mayStillFire(NOW)).toBe(true)
      expect(stopSparesTasks()).toBe(false)

      const none = await readSavedClaudeSchedules(dir, 'unrelated-chat')
      expect(none).toEqual([])
      schedules = new ClaudeLiveSchedules(true)
      expect(schedules.adopt({ work_in_flight: { session_cron_list: [] } }, none)).toBe('none')
      expect(schedules.mayStillFire(NOW)).toBe(false)

      await writeFile(file, '{not valid json')
      const bad = await readSavedClaudeSchedules(dir, SESSION_ID)
      expect(bad).toBeNull()
      schedules = new ClaudeLiveSchedules(true)
      expect(schedules.adopt({ work_in_flight: { session_cron_list: [] } }, bad)).toBe(
        'file_unreadable'
      )
      expect(schedules.unknown).toBe(true)
      expect(schedules.mayStillFire(NOW)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('asks a kept agent before releasing output and keeps unknown if the ask fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-kept-schedules-'))
    const events: Record<string, unknown>[] = []
    vi.spyOn(telemetryClient, 'track').mockImplementation((name, props) => {
      if (name === 'claude_schedules_read') {
        expect(eventSchemas.claude_schedules_read.safeParse(props).success).toBe(true)
        events.push(props)
      }
      return true
    })
    try {
      const openKept = async (reinitialize?: () => Promise<unknown>, initAnswer?: unknown) => {
        const order: string[] = []
        const sessionSchedules = new ClaudeLiveSchedules(true)
        const connection = {
          initializationResult: async () => initAnswer ?? { models: [], commands: [] },
          getSettings: async () => ({}),
          ...(reinitialize
            ? {
                kept: {
                  releaseOutput: () => {
                    order.push('release')
                  },
                  reinitialize: async () => {
                    order.push('reinitialize')
                    return await reinitialize()
                  },
                  pendingReplay: () => undefined,
                  taskIds: [],
                  endedTaskIds: [],
                  workCarried: true,
                  confirmedMode: undefined,
                  ownSettings: false,
                  sparesTasks: true,
                  launchOutgrown: false
                }
              }
            : {})
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow session double exercising openClaudeStructuredSession's kept schedule adoption.
        const session = {
          connection,
          providerSessionId: SESSION_ID,
          fence: 1,
          acquisitionGeneration: 'gen-1',
          options: new Map<string, string>(),
          reportedOptions: {},
          reportedModelMutation: 0,
          confirmedOptions: new Set<string>(),
          appliedInputOptions: new Map<string, string>(),
          capabilities: [],
          backgroundTasks: new ClaudeBackgroundTaskTracker(),
          childWork: new ClaudeChildWorkDecoder(),
          schedules: sessionSchedules,
          commands: new ClaudeSlashCommandCatalog(),
          dispatchSequence: 0,
          latestReadDispatchSequence: 0,
          optionMutationSequence: 0,
          dispatchWaiters: [],
          retiredDispatchWaiters: [],
          replayContentFallbackBlocked: false,
          link: { provider: 'claude', nativeId: SESSION_ID, origin: 'resumed' },
          initialization: {
            proof: createClaudeInitProof(),
            account: 'system',
            launchSendsCustomAuthHeader: false,
            launchExternalAuth: { customAuthHeader: false },
            resumesTranscript: true,
            claudeConfigDir: dir,
            cwd: dir,
            env: {},
            history: { leafUuid: null, covered: true, contextActivity: 0 },
            onLateRefusal: () => {},
            startup: createClaudeStartupOutcome()
          }
        } as unknown as ClaudeSession
        const sessions = new Map([['chat-kept', session]])
        await openClaudeStructuredSession({
          request: {
            sessionId: 'chat-kept',
            fence: 1,
            acquisitionGeneration: 'gen-1',
            signal: new AbortController().signal
          },
          session,
          sessions,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open only reads requestTimeoutMs on deps here.
          deps: { requestTimeoutMs: 1_000 } as never,
          emit: () => {}
        })
        return { order, schedules: sessionSchedules }
      }

      const resumed = await openKept(undefined, {
        models: [],
        commands: [],
        work_in_flight: { session_cron_list: [] }
      })
      expect(resumed.schedules.mayStillFire(NOW)).toBe(false)

      const empty = await openKept(async () => ({ work_in_flight: { session_cron_list: [] } }))
      expect(empty.order).toEqual(['reinitialize', 'release'])
      expect(empty.schedules.mayStillFire(NOW)).toBe(false)

      const failed = await openKept(async () => {
        throw new Error('relay closed')
      })
      expect(failed.order).toEqual(['reinitialize', 'release'])
      expect(failed.schedules.unknown).toBe(true)
      expect(failed.schedules.mayStillFire(NOW)).toBe(true)
      expect(events).toEqual([
        { start: 'resumed', result: 'none' },
        { start: 'kept', result: 'none' },
        { start: 'kept', result: 'ask_failed' }
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

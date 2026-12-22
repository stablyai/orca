import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import { RuntimeClient } from '../runtime/client'
import { formatAutomationShow } from './automation-format'
import { getSkipScheduleSpreadFlag } from './automation-handler-flags'
import { assertAutomationFieldsSupported } from './automation-host-support'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('automations --skip-schedule-spread', () => {
  it('reads opt-out, opt-back-in, and absence', () => {
    expect(getSkipScheduleSpreadFlag(new Map([['skip-schedule-spread', true]]))).toBe(true)
    expect(getSkipScheduleSpreadFlag(new Map([['spread-schedule', true]]))).toBe(false)
    expect(getSkipScheduleSpreadFlag(new Map())).toBeUndefined()
  })

  it('refuses both switches and a value', () => {
    expect(() =>
      getSkipScheduleSpreadFlag(
        new Map([
          ['skip-schedule-spread', true],
          ['spread-schedule', true]
        ])
      )
    ).toThrow('Use either --skip-schedule-spread or --spread-schedule, not both.')
    expect(() => getSkipScheduleSpreadFlag(new Map([['skip-schedule-spread', 'true']]))).toThrow(
      '--skip-schedule-spread does not take a value'
    )
  })

  it('refuses the opt-out on a host without the capability, and allows it on one with it', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: { capabilities: [] },
      _meta: { runtimeId: 'host' }
    })

    await expect(
      assertAutomationFieldsSupported(client, { skipScheduleSpread: true })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('scheduled time')
    })

    call.mockResolvedValue({
      id: 'request',
      ok: true,
      result: { capabilities: [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY] },
      _meta: { runtimeId: 'host' }
    })
    await expect(
      assertAutomationFieldsSupported(client, { skipScheduleSpread: true })
    ).resolves.toBe('host')
  })

  it('refuses an explicit false clear of a saved opt-out on an unsupported host', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: { capabilities: [] },
      _meta: { runtimeId: 'host' }
    })

    await expect(
      assertAutomationFieldsSupported(client, {
        skipScheduleSpread: false,
        currentSkipScheduleSpread: true
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('scheduled time')
    })

    call.mockResolvedValue({
      id: 'request',
      ok: true,
      result: { capabilities: [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY] },
      _meta: { runtimeId: 'rt-supported' }
    })
    await expect(
      assertAutomationFieldsSupported(client, {
        skipScheduleSpread: false,
        currentSkipScheduleSpread: true
      })
    ).resolves.toBe('rt-supported')
  })

  it('never probes the host when the opt-out is absent or false', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

    await expect(
      assertAutomationFieldsSupported(client, { skipScheduleSpread: false })
    ).resolves.toBeUndefined()
    await expect(assertAutomationFieldsSupported(client, {})).resolves.toBeUndefined()
    expect(call).not.toHaveBeenCalled()
  })

  it('shows the saved choice, defaulting to false when absent', () => {
    const base = {
      id: 'a1',
      name: 'Hourly',
      prompt: 'Run.',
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
      timezone: 'UTC',
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      dtstart: 0,
      enabled: true,
      nextRunAt: 0,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 720,
      createdAt: 0,
      updatedAt: 0
    } satisfies Automation
    expect(formatAutomationShow({ automation: base })).toContain('skipScheduleSpread: false')
    expect(formatAutomationShow({ automation: { ...base, skipScheduleSpread: true } })).toContain(
      'skipScheduleSpread: true'
    )
  })
})

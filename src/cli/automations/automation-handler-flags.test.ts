import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_HANDLERS } from './automations'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('automations edit schedule flags', () => {
  it('rejects --trigger none with --schedule before any runtime call, and none alone clears the schedule', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['id', 'automation'],
      ['trigger', 'none'],
      ['schedule', 'weekly']
    ])
    const edit = () =>
      AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

    await expect(edit()).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Use either --trigger or --schedule, not both.'
    })
    expect(call).not.toHaveBeenCalled()

    flags.delete('schedule')
    const automation = { id: 'automation', workspaceMode: 'new_per_run' }
    call.mockResolvedValue({
      id: 'request',
      ok: true,
      result: { automation, owner: null },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await edit()
    expect(call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({ updates: expect.objectContaining(EVENT_ONLY_SCHEDULE) })
    )
  })
})

describe('automations edit --trigger', () => {
  it('sends a lowercase RRULE in uppercase so an older host parses it', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: { automation: { id: 'automation', workspaceMode: 'new_per_run' }, owner: null },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const flags = new Map([
      ['id', 'automation'],
      ['trigger', 'freq=weekly;byday=mo,fr;byhour=9;byminute=0']
    ])

    await AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })

    expect(call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({
        updates: expect.objectContaining({ rrule: 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0' })
      })
    )
  })
})

describe('automations --prompt', () => {
  it('rejects a whitespace-only --prompt on create and passes valid text through unchanged', async () => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['name', 'Daily review'],
      ['trigger', 'daily'],
      ['provider', 'codex'],
      ['prompt', ' \t\n']
    ])
    const create = () =>
      AUTOMATION_HANDLERS['automations create']({
        flags,
        client,
        cwd: '/unused',
        json: true
      })

    await expect(create()).rejects.toMatchObject({ code: 'invalid_argument' })

    flags.set('prompt', '  변경 사항 요약\n    다음 단계\n')
    call.mockResolvedValue({ id: 'request', ok: true, result: {}, _meta: { runtimeId: 'host' } })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await create()
    expect(call).toHaveBeenCalledWith(
      'automation.create',
      expect.objectContaining({ prompt: '  변경 사항 요약\n    다음 단계\n' })
    )
  })

  it.each(['', ' \t\n'])('rejects a blank --prompt %j on edit', async (prompt) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
    const flags = new Map([
      ['id', 'automation'],
      ['prompt', prompt]
    ])

    await expect(
      AUTOMATION_HANDLERS['automations edit']({ flags, client, cwd: '/unused', json: true })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })
})

describe('automations create --base-branch', () => {
  it.each([
    { value: '   ', expected: undefined },
    { value: ' main ', expected: 'main' }
  ])('sends $expected for --base-branch "$value"', async ({ value, expected }) => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi
      .spyOn(client, 'call')
      .mockResolvedValue({ id: 'request', ok: true, result: {}, _meta: { runtimeId: 'host' } })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const flags = new Map([
      ['name', 'Daily review'],
      ['trigger', 'daily'],
      ['provider', 'codex'],
      ['prompt', 'Review changes'],
      ['base-branch', value]
    ])

    await AUTOMATION_HANDLERS['automations create']({ flags, client, cwd: '/unused', json: true })

    const createCall = call.mock.calls.find(([method]) => method === 'automation.create')
    expect(createCall?.[1]).toHaveProperty('baseBranch', expected)
  })
})

describe('automations schedule spread flags', () => {
  it('sends --skip-schedule-spread on create and --spread-schedule on edit', async () => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: {
        automation: { id: 'automation', workspaceMode: 'new_per_run' },
        owner: null,
        capabilities: [AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY]
      },
      _meta: { runtimeId: 'host' }
    })
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)

    await AUTOMATION_HANDLERS['automations create']({
      flags: new Map<string, string | boolean>([
        ['name', 'Hourly'],
        ['trigger', 'hourly'],
        ['provider', 'codex'],
        ['prompt', 'Check'],
        ['skip-schedule-spread', true]
      ]),
      client,
      cwd: '/unused',
      json: true
    })
    const createCall = call.mock.calls.find(([method]) => method === 'automation.create')
    expect(createCall?.[1]).toMatchObject({ skipScheduleSpread: true })

    await AUTOMATION_HANDLERS['automations edit']({
      flags: new Map<string, string | boolean>([
        ['id', 'automation'],
        ['spread-schedule', true]
      ]),
      client,
      cwd: '/unused',
      json: true
    })
    expect(call).toHaveBeenCalledWith(
      'automation.update',
      expect.objectContaining({
        updates: expect.objectContaining({ skipScheduleSpread: false })
      })
    )
  })

  it('refuses both spread switches on edit before any runtime call', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

    await expect(
      AUTOMATION_HANDLERS['automations edit']({
        flags: new Map<string, string | boolean>([
          ['id', 'automation'],
          ['skip-schedule-spread', true],
          ['spread-schedule', true]
        ]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses --skip-schedule-spread create on a host without the capability, without creating', async () => {
    const client = new RuntimeClient('/unused', undefined, null, 'test-host', 'orca')
    const call = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'request',
      ok: true,
      result: {
        capabilities: [] as string[],
        automation: { id: 'automation', workspaceMode: 'new_per_run' }
      },
      _meta: { runtimeId: 'host' }
    })

    await expect(
      AUTOMATION_HANDLERS['automations create']({
        flags: new Map<string, string | boolean>([
          ['name', 'Hourly'],
          ['trigger', 'hourly'],
          ['provider', 'codex'],
          ['prompt', 'Check'],
          ['skip-schedule-spread', true]
        ]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('scheduled time')
    })
    expect(call.mock.calls.some(([method]) => method === 'automation.create')).toBe(false)
  })
})

describe('automations runs', () => {
  it.each([
    ['id', 'Missing value for --id'],
    ['cursor', 'Missing value for --cursor'],
    ['limit', 'Missing value for --limit.']
  ])('rejects an empty --%s before reading any runs', async (option, message) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

    await expect(
      AUTOMATION_HANDLERS['automations runs']({
        flags: new Map([[option, '']]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message })
    expect(call).not.toHaveBeenCalled()
  })
})

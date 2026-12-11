import { describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import { GOOGLE_WRITE_HANDLERS } from './google-write'

function runCalendarWrite(action: 'create' | 'update', args: string[]) {
  const parsed = parseArgs(
    ['calendar', action, ...args],
    GOOGLE_WRITE_COMMAND_SPECS.map((spec) => spec.path),
    GOOGLE_WRITE_COMMAND_SPECS
  )
  const { flags } = normalizeCommandPositionals(GOOGLE_WRITE_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: { calendar: 'primary', event: { id: 'e1', title: 'T' } }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = GOOGLE_WRITE_HANDLERS[`calendar ${action}`]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

async function sentUpdateWhere(args: string[]): Promise<string | undefined> {
  const { done, call } = runCalendarWrite('update', ['e1', ...args])
  await done
  return CalendarUpdateParams.parse(call.mock.calls[0]?.[1]).where
}

describe('calendar update --where', () => {
  it('sends an empty --where so the host clears the location, and omits it otherwise', async () => {
    expect(await sentUpdateWhere(['--title', 'T'])).toBeUndefined()
    expect(await sentUpdateWhere(['--where', ''])).toBe('')
  })
})

// A blank --calendar (an unset shell variable) must fail instead of changing the primary calendar.
it('rejects a blank --calendar before calling Google, and sends a named one', async () => {
  const createArgs = ['--title', 'T', '--start', '2026-11-05T10:00', '--calendar']
  const blank = runCalendarWrite('create', [...createArgs, ' '])
  await expect(blank.done).rejects.toThrow('Missing value for --calendar')
  expect(blank.call).not.toHaveBeenCalled()

  const named = runCalendarWrite('create', [...createArgs, 'team@x.com'])
  await named.done
  expect(named.call).toHaveBeenCalledWith(
    'google.calendar.create',
    expect.objectContaining({ calendar: 'team@x.com' })
  )
})

// A blank when-flag (an unset shell variable) must fail instead of keeping the old time or host default.
it('rejects blank when-flags on calendar update and create before calling Google', async () => {
  for (const [flag, value] of [
    ['start', ''],
    ['end', '   '],
    ['duration', ''],
    ['tz', '   ']
  ] as const) {
    const update = runCalendarWrite('update', [
      'e1',
      '--title',
      'Standup moved',
      `--${flag}`,
      value
    ])
    await expect(update.done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Missing value for --${flag}`
    })
    expect(update.call).not.toHaveBeenCalled()
  }

  const create = runCalendarWrite('create', [
    '--title',
    'T',
    '--start',
    '2026-11-05T10:00',
    '--duration',
    ' '
  ])
  await expect(create.done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Missing value for --duration'
  })
  expect(create.call).not.toHaveBeenCalled()
})

it('omits absent when-flags and sends trimmed non-blank ones', async () => {
  const titleOnly = runCalendarWrite('update', ['e1', '--title', 'Standup moved'])
  await titleOnly.done
  const params = CalendarUpdateParams.parse(titleOnly.call.mock.calls[0]?.[1])
  expect(params.start).toBeUndefined()
  expect(params.end).toBeUndefined()
  expect(params.duration).toBeUndefined()
  expect(params.tz).toBeUndefined()

  const created = runCalendarWrite('create', [
    '--title',
    'T',
    '--start',
    ' 2026-11-05T10:00 ',
    '--duration',
    ' 45m ',
    '--tz',
    ' America/New_York '
  ])
  await created.done
  expect(created.call).toHaveBeenCalledWith(
    'google.calendar.create',
    expect.objectContaining({
      start: '2026-11-05T10:00',
      duration: '45m',
      tz: 'America/New_York'
    })
  )
})

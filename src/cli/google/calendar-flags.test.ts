import { describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_READ_COMMAND_SPECS } from '../specs/google-read'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import { GOOGLE_READ_HANDLERS } from './google-read'
import { GOOGLE_WRITE_HANDLERS } from './google-write'

const SPECS = [...GOOGLE_READ_COMMAND_SPECS, ...GOOGLE_WRITE_COMMAND_SPECS]
const HANDLERS = { ...GOOGLE_READ_HANDLERS, ...GOOGLE_WRITE_HANDLERS }

function runCalendar(action: 'list' | 'get' | 'create' | 'update', args: string[]) {
  const parsed = parseArgs(
    ['calendar', action, ...args],
    SPECS.map((spec) => spec.path),
    SPECS
  )
  const { flags } = normalizeCommandPositionals(SPECS, parsed)
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: { calendar: 'primary', event: { id: 'e1', title: 'T' } }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = HANDLERS[`calendar ${action}`]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

async function sentUpdateWhere(args: string[]): Promise<string | undefined> {
  const { done, call } = runCalendar('update', ['e1', ...args])
  await done
  return CalendarUpdateParams.parse(call.mock.calls[0]?.[1]).where
}

describe('calendar update --where', () => {
  it('sends an empty --where so the host clears the location, and omits it otherwise', async () => {
    expect(await sentUpdateWhere(['--title', 'T'])).toBeUndefined()
    expect(await sentUpdateWhere(['--where', ''])).toBe('')
  })
})

// A blank --calendar (an unset shell variable) must fail instead of using the primary calendar.
it.each([
  ['list', []],
  ['get', ['calendar:primary:event:e1']]
] as const)(
  'calendar %s rejects a blank --calendar before calling Google',
  async (action, args) => {
    const { done, call } = runCalendar(action, [...args, '--calendar', ' '])
    await expect(done).rejects.toThrow('Missing value for --calendar')
    expect(call).not.toHaveBeenCalled()
  }
)

it('rejects a blank --calendar before calling Google, and sends a named one', async () => {
  const createArgs = ['--title', 'T', '--start', '2026-11-05T10:00', '--calendar']
  const blank = runCalendar('create', [...createArgs, ' '])
  await expect(blank.done).rejects.toThrow('Missing value for --calendar')
  expect(blank.call).not.toHaveBeenCalled()

  const named = runCalendar('create', [...createArgs, 'team@x.com'])
  await named.done
  expect(named.call).toHaveBeenCalledWith(
    'google.calendar.create',
    expect.objectContaining({ calendar: 'team@x.com' })
  )
})

it('rejects an empty --without before calling Google', async () => {
  const { done, call } = runCalendar('update', ['e1', '--without', ''])
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: `--without "" doesn't list anything.`
  })
  expect(call).not.toHaveBeenCalled()
})

it('rejects a blank --title, --start, --end, --duration or --tz before calling Google', async () => {
  for (const [action, flag, args] of [
    ['update', 'title', ['e1', '--title', ' ']],
    ['update', 'start', ['e1', '--title', 'Moved', '--start', '']],
    ['update', 'end', ['e1', '--end', ' ']],
    ['update', 'tz', ['e1', '--start', '2026-11-05T10:00', '--tz', '']],
    ['create', 'duration', ['--title', 'T', '--start', '2026-11-05T10:00', '--duration', '']]
  ] as const) {
    const blank = runCalendar(action, [...args])
    await expect(blank.done).rejects.toThrow(`Missing value for --${flag}`)
    expect(blank.call).not.toHaveBeenCalled()
  }
})

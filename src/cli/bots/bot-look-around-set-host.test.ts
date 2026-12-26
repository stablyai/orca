import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { RuntimeRequestSelection } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { BOT_LOOK_AROUND_HANDLERS } from './bot-look-around'

/** `orca bot look-around set …` against a host advertising `capabilities`; what it sent, if anything. */
async function setOn(capabilities: string[], flags: [string, string | boolean][]) {
  const sent: unknown[] = []
  const call = async (
    _method: string,
    params: unknown,
    options?: { requestSelection?: RuntimeRequestSelection }
  ) => {
    // As the transport does: the host's status picks what goes out, or refuses before anything does.
    sent.push(options?.requestSelection?.paramsForStatus({ capabilities }) ?? params)
    return { result: { change: 'ok' } }
  }
  const failure = await BOT_LOOK_AROUND_HANDLERS['bot look-around set']({
    flags: new Map<string, string | boolean>(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without --bot the handler uses only client.call.
    client: { call } as never,
    cwd: '/',
    json: true,
    rawArgs: []
  }).then(
    () => null,
    (error: unknown) => error
  )
  return { sent, failure }
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca bot look-around set against an older host', () => {
  it.each<[string, [string, string | boolean][]]>([
    ['--every custom', [['every', 'custom']]],
    ['--interval', [['interval', '30m']]],
    ['--from', [['from', '09:00']]],
    ['--to', [['to', '18:00']]],
    ['--tz', [['tz', 'Asia/Shanghai']]]
  ])('refuses %s instead of answering "unchanged"', async (_flag, flags) => {
    const { sent, failure } = await setOn([], flags)
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'incompatible_runtime' })
  })

  it('still sends a preset, which every host knows', async () => {
    const { sent, failure } = await setOn([], [['every', 'every-2h']])
    expect(failure).toBeNull()
    expect(sent).toEqual([{ every: 'every-2h' }])
  })

  it('sends custom hours to a host that keeps them', async () => {
    const { sent, failure } = await setOn(
      [BOTS_LOOK_AROUND_CUSTOM_RUNTIME_CAPABILITY],
      [
        ['every', 'custom'],
        ['interval', '1h'],
        ['tz', 'Asia/Shanghai']
      ]
    )
    expect(failure).toBeNull()
    expect(sent).toEqual([
      { every: 'custom', custom: { intervalMinutes: 60 }, timeZone: 'Asia/Shanghai' }
    ])
  })
})

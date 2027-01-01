// CLI-level tests for `orca wecom tools` and `orca wecom call` (spec flags, parsing, handler dispatch).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { WECOM_COMMAND_SPECS } from '../specs/wecom'
import { WECOM_HANDLERS } from '../wecom/wecom'
import { BOT_HANDLER_GROUPS } from '../bots/bot-handler-groups'

describe('orca wecom tools / call CLI specs & handlers', () => {
  const allSpecs = WECOM_COMMAND_SPECS
  const allPaths = WECOM_COMMAND_SPECS.map((s) => s.path)

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('registers tools and call in handler manifest keys and exports matching handlers', () => {
    const group = BOT_HANDLER_GROUPS.find((g) => g.name === 'wecom')
    expect(group?.keys).toEqual(
      expect.arrayContaining([
        'wecom find',
        'wecom post',
        'wecom attach',
        'wecom tools',
        'wecom call'
      ])
    )
    expect(WECOM_HANDLERS['wecom tools']).toBeTypeOf('function')
    expect(WECOM_HANDLERS['wecom call']).toBeTypeOf('function')
  })

  it('parses `orca wecom call /calendar/schedules/list --data ...` and dot name with --args', () => {
    const slash = normalizeCommandPositionals(
      allSpecs,
      parseArgs(
        ['wecom', 'call', '/calendar/schedules/list', '--data', '{"begin_time":"2026-12-30"}'],
        allPaths,
        allSpecs
      )
    )
    expect(slash.commandPath).toEqual(['wecom', 'call'])
    expect(slash.flags.get('method')).toBe('/calendar/schedules/list')
    expect(slash.flags.get('data')).toBe('{"begin_time":"2026-12-30"}')
    expect(() => validateCommandAndFlags(allSpecs, slash)).not.toThrow()

    const dotted = normalizeCommandPositionals(
      allSpecs,
      parseArgs(
        ['wecom', 'call', 'calendar.schedules.list', '--args', '{"subject":"周会"}'],
        allPaths,
        allSpecs
      )
    )
    expect(() => validateCommandAndFlags(allSpecs, dotted)).not.toThrow()
    expect(dotted.flags.get('args')).toBe('{"subject":"周会"}')

    const unknownFlag = normalizeCommandPositionals(
      allSpecs,
      parseArgs(
        ['wecom', 'call', '/calendar/schedules/list', '--json-body', '{}'],
        allPaths,
        allSpecs
      )
    )
    expect(() => validateCommandAndFlags(allSpecs, unknownFlag)).toThrow()
  })

  it('rejects invalid or quote-stripped JSON in --data/--args before any RPC call', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'test-session-1')
    const callRpc = vi.fn()
    const fakeClient = { call: callRpc, isRemote: false }
    await expect(
      WECOM_HANDLERS['wecom call']!({
        flags: new Map<string, string | boolean>([
          ['method', '/calendar/schedules/list'],
          ['data', '{begin_time:2026}']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
        client: fakeClient as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toThrow(/JSON/)
    expect(callRpc).not.toHaveBeenCalled()
  })

  it('dispatches call with method ref and params to connector.act with source=wecom and verb=call', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'test-session-1')
    const callRpc = vi.fn(async () => ({
      result: { ok: true, result: { path: '/calendar/schedules/list', data: { list: [] } } }
    }))
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
    await WECOM_HANDLERS['wecom call']!({
      flags: new Map<string, string | boolean>([
        ['method', '/calendar/schedules/list'],
        ['data', '{"begin_time":"2026-12-30 00:00:00"}']
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      client: { call: callRpc, isRemote: false } as never,
      cwd: process.cwd(),
      json: false
    })
    expect(callRpc).toHaveBeenCalledWith(
      'connector.act',
      expect.objectContaining({
        sessionId: 'test-session-1',
        source: 'wecom',
        verb: 'call',
        ref: '/calendar/schedules/list',
        args: { params: { begin_time: '2026-12-30 00:00:00' } }
      }),
      expect.anything()
    )
    expect(logs.join('\n')).toContain('OK /calendar/schedules/list')
  })

  it('dispatches tools with service arg to connector.act with verb=tools', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'test-session-1')
    const callRpc = vi.fn(async () => ({
      result: { ok: true, result: { service: 'calendar', methods: [], note: 'ok' } }
    }))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await WECOM_HANDLERS['wecom tools']!({
      flags: new Map<string, string | boolean>([['service', 'calendar']]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      client: { call: callRpc, isRemote: false } as never,
      cwd: process.cwd(),
      json: true
    })
    expect(callRpc).toHaveBeenCalledWith(
      'connector.act',
      expect.objectContaining({ verb: 'tools', args: { service: 'calendar' } }),
      expect.anything()
    )
  })
})

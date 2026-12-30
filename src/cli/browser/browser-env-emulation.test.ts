import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOrcaBrowserCommand } from '#shared/browser/automation/orca-browser-cli-commands'
import { BROWSER_PAGE_EMULATION_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { SetMedia, SetTimezone } from '#shared/rpc-contract/browser/browser-params'
import {
  findCommandSpec,
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../arguments/args'
import { FLAG_HELP_TEXT } from '../discovery/flag-help-text'
import { formatCommandHelp } from '../discovery/help'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'
import { BROWSER_ENV_HANDLERS } from './browser-env'

const COMMAND_PATHS = COMMAND_SPECS.map((spec) => spec.path)

function parseCliCommand(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

function createStubClient(
  capabilities: string[] = [BROWSER_PAGE_EMULATION_RUNTIME_CAPABILITY],
  reply: (method: string, params: unknown) => unknown = (_method, params) => params
) {
  const client = new RuntimeClient(undefined, undefined, null, null)
  const calls: { method: string; params: unknown }[] = []
  const callSpy = vi.spyOn(client, 'call').mockImplementation(async (...args: unknown[]) => {
    const method = String(args[0])
    const params = args[1]
    calls.push({ method, params })
    if (method === 'status.get') {
      return {
        id: 'req-status',
        ok: true,
        result: { capabilities },
        _meta: { runtimeId: 'rt-1' }
      }
    }
    return {
      id: 'req-1',
      ok: true,
      result: reply(method, params),
      _meta: { runtimeId: 'rt-1' }
    }
  })
  return { client, calls, callSpy }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca browser set media & set timezone CLI', () => {
  it('registers browser set media with --forced-colors/--reset and browser set timezone with --timezone/--reset', () => {
    const mediaSpec = findCommandSpec(COMMAND_SPECS, ['browser', 'set', 'media'])
    expect(mediaSpec?.allowedFlags).toEqual(
      expect.arrayContaining(['color-scheme', 'reduced-motion', 'forced-colors', 'reset'])
    )
    expect(mediaSpec?.booleanFlags).toContain('reset')
    expect(mediaSpec?.browserPageTarget).toBe(true)

    const timezoneSpec = findCommandSpec(COMMAND_SPECS, ['browser', 'set', 'timezone'])
    expect(timezoneSpec?.allowedFlags).toEqual(expect.arrayContaining(['timezone', 'reset']))
    expect(timezoneSpec?.booleanFlags).toContain('reset')
    expect(timezoneSpec?.browserPageTarget).toBe(true)

    expect(
      parseOrcaBrowserCommand(
        'orca browser set timezone --page page-1 --timezone America/Los_Angeles'
      )
    ).toEqual({
      pageId: 'page-1',
      selectsOtherHost: false
    })
  })

  it('forwards valid --forced-colors values, sibling media flags, and --reset for set media', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { client, calls } = createStubClient()
    const run = async (argv: string[]) => {
      const parsed = parseCliCommand(argv)
      await BROWSER_ENV_HANDLERS['set media']({
        flags: parsed.flags,
        client,
        cwd: '/tmp',
        json: false
      })
    }

    await run(['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', 'active'])
    await run(['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', 'none'])
    await run(['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', 'reset'])
    await run([
      'browser',
      'set',
      'media',
      '--page',
      'page-1',
      '--color-scheme',
      'dark',
      '--reduced-motion',
      'reduce',
      '--forced-colors',
      'active'
    ])
    await run(['browser', 'set', 'media', '--page', 'page-1', '--reset'])

    const mediaCalls = calls.filter((entry) => entry.method === 'browser.setMedia')
    expect(mediaCalls).toEqual([
      { method: 'browser.setMedia', params: { forcedColors: 'active', page: 'page-1' } },
      { method: 'browser.setMedia', params: { forcedColors: 'none', page: 'page-1' } },
      { method: 'browser.setMedia', params: { forcedColors: 'reset', page: 'page-1' } },
      {
        method: 'browser.setMedia',
        params: {
          colorScheme: 'dark',
          reducedMotion: 'reduce',
          forcedColors: 'active',
          page: 'page-1'
        }
      },
      { method: 'browser.setMedia', params: { reset: true, page: 'page-1' } }
    ])
    expect(log.mock.calls.at(-1)).toEqual(['Media preferences reset'])
  })

  it('rejects unsupported set media values and conflicting --reset before calling RPC', async () => {
    const { client, calls } = createStubClient()
    const run = async (argv: string[]) => {
      const parsed = parseCliCommand(argv)
      await BROWSER_ENV_HANDLERS['set media']({
        flags: parsed.flags,
        client,
        cwd: '/tmp',
        json: false
      })
    }

    for (const argv of [
      ['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', 'auto'],
      ['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', 'ACTIVE'],
      ['browser', 'set', 'media', '--page', 'page-1', '--forced-colors', ''],
      ['browser', 'set', 'media', '--page', 'page-1', '--color-scheme', 'sepia'],
      ['browser', 'set', 'media', '--page', 'page-1', '--reduced-motion', 'always'],
      ['browser', 'set', 'media', '--page', 'page-1', '--reset', '--forced-colors', 'active'],
      ['browser', 'set', 'media', '--page', 'page-1', '--reset', '--color-scheme', 'dark']
    ]) {
      await expect(run(argv), argv.join(' ')).rejects.toMatchObject({
        code: 'invalid_argument'
      })
    }
    expect(calls).toEqual([])
  })

  it('refuses --forced-colors or --reset when an older runtime lacks page emulation support', async () => {
    const { client, calls } = createStubClient([])
    const parsed = parseCliCommand([
      'browser',
      'set',
      'media',
      '--page',
      'page-1',
      '--forced-colors',
      'active'
    ])
    await expect(
      BROWSER_ENV_HANDLERS['set media']({
        flags: parsed.flags,
        client,
        cwd: '/tmp',
        json: false
      })
    ).rejects.toBeInstanceOf(RuntimeClientError)
    expect(calls.map((entry) => entry.method)).toEqual(['status.get'])
  })

  it('forwards valid IANA timezones and --reset for set timezone', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { client, calls } = createStubClient()
    const run = async (argv: string[]) => {
      const parsed = parseCliCommand(argv)
      await BROWSER_ENV_HANDLERS['set timezone']({
        flags: parsed.flags,
        client,
        cwd: '/tmp',
        json: false
      })
    }

    await run([
      'browser',
      'set',
      'timezone',
      '--page',
      'page-1',
      '--timezone',
      'America/Los_Angeles'
    ])
    await run(['browser', 'set', 'timezone', '--page', 'page-2', '--timezone', 'UTC'])
    await run(['browser', 'set', 'timezone', '--page', 'page-1', '--reset'])

    expect(calls).toEqual([
      {
        method: 'browser.setTimezone',
        params: { timezone: 'America/Los_Angeles', page: 'page-1' }
      },
      { method: 'browser.setTimezone', params: { timezone: 'UTC', page: 'page-2' } },
      { method: 'browser.setTimezone', params: { reset: true, page: 'page-1' } }
    ])
    expect(log.mock.calls).toEqual([
      ['Time zone set to America/Los_Angeles'],
      ['Time zone set to UTC'],
      ['Time zone reset']
    ])
  })

  it('rejects missing, conflicting, whitespace-padded, or invalid IANA timezones before RPC', async () => {
    const { client, calls } = createStubClient()
    const run = async (argv: string[]) => {
      const parsed = parseCliCommand(argv)
      await BROWSER_ENV_HANDLERS['set timezone']({
        flags: parsed.flags,
        client,
        cwd: '/tmp',
        json: false
      })
    }

    for (const [argv, pattern] of [
      [['browser', 'set', 'timezone', '--page', 'page-1'], /--timezone|--reset/i],
      [
        [
          'browser',
          'set',
          'timezone',
          '--page',
          'page-1',
          '--timezone',
          'America/Los_Angeles',
          '--reset'
        ],
        /--reset takes no --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', 'Mars/Olympus'],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', 'Invalid/Zone'],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', ''],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', '   '],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', ' America/Los_Angeles'],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', 'America/Los_Angeles '],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', '+08:00'],
        /Unsupported --timezone/i
      ],
      [
        ['browser', 'set', 'timezone', '--page', 'page-1', '--timezone', 'america/los_angeles'],
        /Unsupported --timezone/i
      ]
    ] as const) {
      await expect(run([...argv]), argv.join(' ')).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringMatching(pattern)
      })
    }
    expect(calls).toEqual([])
  })

  it('enforces the same media and timezone validation rules in RPC Zod schemas', () => {
    expect(SetMedia.safeParse({ forcedColors: 'active', page: 'page-1' }).success).toBe(true)
    expect(SetMedia.safeParse({ forcedColors: 'none', colorScheme: 'dark' }).success).toBe(true)
    expect(SetMedia.safeParse({ forcedColors: 'reset' }).success).toBe(true)
    expect(SetMedia.safeParse({ reset: true }).success).toBe(true)
    expect(SetMedia.safeParse({}).success).toBe(true)
    expect(SetMedia.safeParse({ forcedColors: 'invalid' }).success).toBe(false)
    expect(SetMedia.safeParse({ forcedColors: '' }).success).toBe(false)
    expect(SetMedia.safeParse({ reset: true, forcedColors: 'active' }).success).toBe(false)

    expect(SetTimezone.safeParse({ timezone: 'America/Los_Angeles', page: 'page-1' }).success).toBe(
      true
    )
    expect(SetTimezone.safeParse({ timezone: 'UTC' }).success).toBe(true)
    expect(SetTimezone.safeParse({ reset: true }).success).toBe(true)
    expect(SetTimezone.safeParse({}).success).toBe(false)
    expect(SetTimezone.safeParse({ timezone: 'America/Los_Angeles', reset: true }).success).toBe(
      false
    )
    expect(SetTimezone.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false)
    expect(SetTimezone.safeParse({ timezone: 'America/Los_Angeles' }).success).toBe(true)
    expect(SetTimezone.safeParse({ timezone: ' America/Los_Angeles' }).success).toBe(false)
    expect(SetTimezone.safeParse({ timezone: '+08:00' }).success).toBe(false)
  })

  it('documents --forced-colors, --timezone, and --reset in CLI help output', () => {
    expect(FLAG_HELP_TEXT['forced-colors']).toMatch(/active.*none.*reset/i)

    const mediaSpec = findCommandSpec(COMMAND_SPECS, ['browser', 'set', 'media'])
    expect(mediaSpec).toBeDefined()
    const mediaHelp = formatCommandHelp(mediaSpec!)
    expect(mediaHelp).toMatch(/--forced-colors\s+\S+.*active.*none.*reset/i)
    expect(mediaHelp).toMatch(/--forced-colors[^\n]*only/i)
    expect(mediaHelp).toMatch(/--reset\s+\S+/)

    const timezoneSpec = findCommandSpec(COMMAND_SPECS, ['browser', 'set', 'timezone'])
    expect(timezoneSpec).toBeDefined()
    const timezoneHelp = formatCommandHelp(timezoneSpec!)
    expect(timezoneHelp).toMatch(/--timezone\s+\S+.*IANA/i)
    expect(timezoneHelp).toMatch(/--reset\s+\S+/)
  })
})

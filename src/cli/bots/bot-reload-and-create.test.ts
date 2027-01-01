// Guards CLI arg parsing (booleanFlags), capability gating, and formatting for bot create --no-greeting and bot reload.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY,
  BOTS_RELOAD_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { proposalCreateParams } from '#shared/bots/create/bot-proposal'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeCallOptions } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'
import { BOT_CREATE_HANDLERS } from './bot-create'
import { BOT_RELOAD_HANDLERS } from './bot-reload'

const PATHS = COMMAND_SPECS.map((spec) => spec.path)

function parseCli(argv: string[]) {
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, PATHS, COMMAND_SPECS))
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

function createStubClient(
  capabilities: readonly string[],
  responder: (method: string, params: unknown) => unknown
): { client: RuntimeClient; calls: { method: string; params: unknown }[] } {
  const client = new RuntimeClient('/tmp', 5_000, null, null)
  const calls: { method: string; params: unknown }[] = []
  Object.defineProperty(client, 'call', {
    value: async (
      method: string,
      params?: unknown,
      options?: RuntimeCallOptions
    ): Promise<RuntimeRpcSuccess<unknown>> => {
      const selected = options?.requestSelection
        ? options.requestSelection.paramsForStatus({ capabilities })
        : params
      calls.push({ method, params: selected })
      return {
        id: 'req-1',
        ok: true,
        result: responder(method, selected),
        _meta: { runtimeId: 'local' }
      }
    }
  })
  return { client, calls }
}

describe('orca bot create --no-greeting & orca bot reload CLI', () => {
  const originalSession = process.env.ORCA_AGENT_SESSION_ID

  afterEach(() => {
    if (originalSession === undefined) {
      delete process.env.ORCA_AGENT_SESSION_ID
    } else {
      process.env.ORCA_AGENT_SESSION_ID = originalSession
    }
    vi.restoreAllMocks()
  })

  it('registers --no-greeting as a boolean flag on bot create and rejects value forms', () => {
    const parsed = parseCli([
      'bot',
      'create',
      '--offer',
      '--name',
      'Helper',
      '--purpose',
      'Helps with setup',
      '--no-greeting'
    ])
    expect(parsed.flags.get('no-greeting')).toBe(true)

    expect(() =>
      parseCli([
        'bot',
        'create',
        '--offer',
        '--name',
        'Helper',
        '--purpose',
        'Helps with setup',
        '--no-greeting=true'
      ])
    ).toThrow(/does not take a value/i)

    expect(() =>
      parseCli([
        'bot',
        'create',
        '--offer',
        '--name',
        'Helper',
        '--purpose',
        'Helps with setup',
        '--no-greeting',
        'true'
      ])
    ).toThrow(/Unknown command: bot create true/i)
  })

  it('threads noGreeting through bot create --offer with capability gating and proposalCreateParams', async () => {
    process.env.ORCA_AGENT_SESSION_ID = '11111111-1111-4111-8111-111111111111'
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const parsed = parseCli([
      'bot',
      'create',
      '--offer',
      '--name',
      'Helper',
      '--purpose',
      'Helps with setup',
      '--no-greeting'
    ])

    const oldStub = createStubClient([], () => ({
      offered: true,
      message: 'Offer shown.'
    }))
    await expect(
      BOT_CREATE_HANDLERS['bot create']({
        flags: parsed.flags,
        client: oldStub.client,
        cwd: '/tmp',
        json: false
      })
    ).rejects.toThrow(/no-greeting|greeting/i)

    const newStub = createStubClient([BOTS_CREATE_NO_GREETING_RUNTIME_CAPABILITY], () => ({
      offered: true,
      message: 'Offer shown without greeting.'
    }))
    await BOT_CREATE_HANDLERS['bot create']({
      flags: parsed.flags,
      client: newStub.client,
      cwd: '/tmp',
      json: false
    })
    expect(newStub.calls).toEqual([
      {
        method: 'bots.createOffer',
        params: {
          callerSessionId: '11111111-1111-4111-8111-111111111111',
          name: 'Helper',
          purpose: 'Helps with setup',
          noGreeting: true
        }
      }
    ])
    expect(logSpy).toHaveBeenCalledWith('Offer shown without greeting.')

    expect(
      proposalCreateParams(
        { name: 'Helper', purpose: 'Helps with setup', noGreeting: true },
        'codex',
        { templatePackages: true }
      )
    ).toMatchObject({ name: 'Helper', agent: 'codex', noGreeting: true })

    expect(
      proposalCreateParams({ name: 'Helper', purpose: 'Helps with setup' }, 'codex', {
        templatePackages: true
      })
    ).not.toHaveProperty('noGreeting')
  })

  it('parses bot reload flags and positionals, gates capability, and formats reload states', async () => {
    const byFlag = parseCli(['bot', 'reload', '--bot', 'reviewer', '--chat', 'chat:abc', '--json'])
    expect(byFlag.flags.get('bot')).toBe('reviewer')
    expect(byFlag.flags.get('chat')).toBe('chat:abc')
    expect(byFlag.flags.get('json')).toBe(true)

    const byPositional = parseCli(['bot', 'reload', 'reviewer'])
    expect(byPositional.flags.get('bot')).toBe('reviewer')

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const makeClient = (capabilities: string[], status: 'reloaded' | 'deferred' | 'notRunning') =>
      createStubClient(capabilities, (_method, params) => {
        const requestedChat =
          typeof params === 'object' &&
          params !== null &&
          'chatId' in params &&
          typeof params.chatId === 'string'
            ? params.chatId
            : 'chat-home'
        return {
          botId: 'bot-1',
          bot: 'Reviewer',
          status,
          chats: [{ chatId: requestedChat, home: requestedChat === 'chat-home', status }]
        }
      })

    await expect(
      BOT_RELOAD_HANDLERS['bot reload']({
        flags: byPositional.flags,
        client: makeClient([], 'reloaded').client,
        cwd: '/tmp',
        json: false
      })
    ).rejects.toThrow(/reload/i)

    const scoped = makeClient([BOTS_RELOAD_RUNTIME_CAPABILITY], 'reloaded')
    await BOT_RELOAD_HANDLERS['bot reload']({
      flags: byFlag.flags,
      client: scoped.client,
      cwd: '/tmp',
      json: true
    })
    expect(scoped.calls).toEqual([
      { method: 'bots.reload', params: { bot: 'reviewer', chatId: 'chat:abc' } }
    ])
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))).toMatchObject({
      ok: true,
      result: {
        status: 'reloaded',
        chats: [{ chatId: 'chat:abc', home: false, status: 'reloaded' }]
      }
    })

    await BOT_RELOAD_HANDLERS['bot reload']({
      flags: byPositional.flags,
      client: makeClient([BOTS_RELOAD_RUNTIME_CAPABILITY], 'reloaded').client,
      cwd: '/tmp',
      json: false
    })
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringMatching(/Reloaded Reviewer/i))

    await BOT_RELOAD_HANDLERS['bot reload']({
      flags: byPositional.flags,
      client: makeClient([BOTS_RELOAD_RUNTIME_CAPABILITY], 'deferred').client,
      cwd: '/tmp',
      json: false
    })
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringMatching(/Deferred reload for Reviewer/i))

    await BOT_RELOAD_HANDLERS['bot reload']({
      flags: byPositional.flags,
      client: makeClient([BOTS_RELOAD_RUNTIME_CAPABILITY], 'notRunning').client,
      cwd: '/tmp',
      json: false
    })
    expect(logSpy).toHaveBeenLastCalledWith(expect.stringMatching(/no running/i))
  })
})

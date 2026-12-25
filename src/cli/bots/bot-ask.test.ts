import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_ASK_CLIENT_GRACE_MS, type BotAskResult } from '../../shared/bots/bot-ask-result'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { COMMAND_SPECS } from '../specs'
import { resolveRuntimeMethodTimeoutMs } from '../runtime/connection/runtime-request-timeout'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import {
  BOT_ASK_HANDLERS,
  botAskExitCode,
  formatBotAskResult,
  parseBotAskTimeoutMs
} from './bot-ask'

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

type RpcCallMock = (
  method: string,
  params?: unknown,
  options?: RuntimeCallOptions
) => Promise<RuntimeRpcSuccess<unknown>>

function stubClient(
  call: RpcCallMock,
  extra: Partial<Pick<RuntimeClient, 'isRemote'>> = {}
): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub supplies only fields read by BOT_ASK_HANDLERS.
  return { call, isRemote: false, ...extra } as unknown as RuntimeClient
}

describe('orca bot ask CLI spec and args', () => {
  it('parses --bot, --ephemeral, --timeout, --json, and positional prompt without flag capture', () => {
    const argv = [
      'bot',
      'ask',
      '--bot',
      'Scout',
      '--ephemeral',
      '--timeout',
      '120',
      '--json',
      'Summarize open PRs'
    ]
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    validateCommandAndFlags(COMMAND_SPECS, parsed)

    expect(parsed.commandPath).toEqual(['bot', 'ask'])
    expect(parsed.flags.get('bot')).toBe('Scout')
    expect(parsed.flags.get('ephemeral')).toBe(true)
    expect(parsed.flags.get('timeout')).toBe('120')
    expect(parsed.flags.get('json')).toBe(true)
    expect(parsed.flags.get('prompt')).toBe('Summarize open PRs')
    expect(parseBotAskTimeoutMs(parsed.flags)).toBe(120_000)
  })

  it('rejects --timeout values exceeding 600 seconds', () => {
    const flags = new Map<string, string | boolean>([['timeout', '601']])
    expect(() => parseBotAskTimeoutMs(flags)).toThrow('--timeout can be at most 600 seconds.')
  })

  it('grants long-poll grace window on bots.ask runtime timeouts', () => {
    expect(resolveRuntimeMethodTimeoutMs('bots.ask', { timeoutMs: 120_000 }, 60_000)).toBe(
      120_000 + BOT_ASK_CLIENT_GRACE_MS
    )
  })
})

describe('orca bot ask exit codes and formatting', () => {
  it.each<[Pick<BotAskResult, 'status' | 'outcome'>, number]>([
    [{ status: 'done', outcome: 'success' }, 0],
    [{ status: 'timed_out', outcome: null }, 2],
    [{ status: 'refused', outcome: null }, 1],
    [{ status: 'error', outcome: null }, 1],
    [{ status: 'done', outcome: 'failure' }, 1],
    [{ status: 'done', outcome: 'cancellation' }, 1]
  ])('maps %j to exit code %i', (result, expectedExitCode) => {
    expect(botAskExitCode(result)).toBe(expectedExitCode)
  })

  it('prints final reply on success and sets exit code 2 when timed out', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const call = vi.fn(async () => ({
      ok: true as const,
      id: 'rpc-1',
      _meta: { runtimeId: 'test-runtime' },
      result: {
        bot: 'Scout',
        botId: 'bot-1',
        ephemeral: true,
        sessionId: null,
        status: 'timed_out',
        outcome: null,
        reply: null,
        provider: 'codex',
        model: 'gpt-5.4',
        error: 'Timed out while turn_running',
        cleanedUp: true
      } satisfies BotAskResult
    }))
    await BOT_ASK_HANDLERS['bot ask']({
      flags: new Map<string, string | boolean>([
        ['bot', 'Scout'],
        ['ephemeral', true],
        ['timeout', '120'],
        ['prompt', 'Check status']
      ]),
      client: stubClient(call),
      json: true,
      cwd: process.cwd()
    })

    expect(call).toHaveBeenCalledWith(
      'bots.ask',
      {
        bot: 'Scout',
        prompt: 'Check status',
        ephemeral: true,
        timeoutMs: 120_000
      },
      { timeoutMs: 120_000 + BOT_ASK_CLIENT_GRACE_MS }
    )
    expect(process.exitCode).toBe(2)
    expect(logSpy).toHaveBeenCalledTimes(1)
  })

  it('turns method_not_found into an incompatible_runtime message', async () => {
    const call = vi.fn(async () => {
      throw new RuntimeClientError('method_not_found', 'Unknown RPC method: bots.ask')
    })
    await expect(
      BOT_ASK_HANDLERS['bot ask']({
        flags: new Map<string, string | boolean>([['prompt', 'Hello']]),
        client: stubClient(call),
        json: false,
        cwd: process.cwd()
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  })

  it('formats plain text reply cleanly on done/success', () => {
    expect(
      formatBotAskResult({
        bot: 'Scout',
        botId: 'bot-1',
        ephemeral: true,
        sessionId: null,
        status: 'done',
        outcome: 'success',
        reply: 'All systems nominal.',
        provider: 'codex',
        model: 'gpt-5.4'
      })
    ).toBe('All systems nominal.')
  })
})

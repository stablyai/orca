import { describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'
import { parseBrowserTabColor, parseBrowserTabPinned } from './browser-tab-props'

const PATHS = COMMAND_SPECS.map((spec) => spec.path)

type RpcCall = { method: string; params: unknown }

function reply<T>(result: T): RuntimeRpcSuccess<T> {
  return { id: '1', ok: true, result, _meta: { runtimeId: 'rt-1' } }
}

async function runCli(
  argv: string[],
  calls: RpcCall[],
  options: { failProps?: boolean | Error } = {}
): Promise<string[]> {
  const lines: string[] = []
  const client = new RuntimeClient()
  vi.spyOn(client, 'call').mockImplementation(async (method: string, params?: unknown) => {
    calls.push({ method, params })
    if (method === 'browser.tabCreate') {
      return reply({ browserPageId: 'page-1' })
    }
    if (method === 'browser.tabShow') {
      return reply({
        tab: {
          browserPageId: 'page-1',
          unifiedTabId: 'tab-1',
          worktreeId: 'wt-1',
          index: 0,
          url: 'https://example.com',
          title: 'Example',
          active: true
        }
      })
    }
    if (method === 'session.tabs.setTabProps') {
      if (options.failProps) {
        throw typeof options.failProps === 'boolean'
          ? new Error('setTabProps failed')
          : options.failProps
      }
      return reply({ updated: true })
    }
    throw new Error(`unexpected RPC ${method}`)
  })
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  try {
    const parsed = parseArgs(argv, PATHS, COMMAND_SPECS)
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: process.cwd(),
      json: parsed.flags.has('json'),
      rawArgs: argv
    })
  } finally {
    log.mockRestore()
  }
  return lines
}

describe('browser tab color and pin CLI', () => {
  it('maps named colors and clears with none', () => {
    expect(parseBrowserTabColor('red')).toBe('#ef4444')
    expect(parseBrowserTabColor('BLUE')).toBe('#3b82f6')
    expect(parseBrowserTabColor('#1F6feb')).toBe('#1f6feb')
    expect(parseBrowserTabColor('none')).toBeNull()
    expect(() => parseBrowserTabColor('mauve')).toThrow('--color must be')
    expect(() => parseBrowserTabColor('toString')).toThrow('--color must be')
    expect(parseBrowserTabPinned('true')).toBe(true)
    expect(parseBrowserTabPinned('false')).toBe(false)
    expect(() => parseBrowserTabPinned('yes')).toThrow('--pinned must be true or false')
  })

  it('creates a tab and applies color and pin through session.tabs.setTabProps', async () => {
    const calls: RpcCall[] = []
    const lines = await runCli(
      [
        'browser',
        'tab',
        'create',
        '--url',
        'https://example.com',
        '--worktree',
        'wt-1',
        '--color',
        'red',
        '--pinned',
        '--json'
      ],
      calls
    )

    expect(calls.map((call) => call.method)).toEqual([
      'browser.tabCreate',
      'browser.tabShow',
      'session.tabs.setTabProps'
    ])
    expect(calls[1]?.params).toEqual({ page: 'page-1', worktree: 'wt-1' })
    expect(calls[2]?.params).toEqual({
      worktree: 'wt-1',
      tabId: 'tab-1',
      color: '#ef4444',
      isPinned: true
    })
    expect(JSON.parse(lines.join('\n')).result).toEqual({ browserPageId: 'page-1' })
  })

  it('updates an existing page and clears color while unpinning', async () => {
    const calls: RpcCall[] = []
    const lines = await runCli(
      [
        'browser',
        'tab',
        'set',
        '--page',
        'page-alias',
        '--color',
        'none',
        '--pinned',
        'false',
        '--json'
      ],
      calls
    )

    expect(calls.map((call) => call.method)).toEqual([
      'browser.tabShow',
      'session.tabs.setTabProps'
    ])
    expect(calls[0]?.params).toEqual({ page: 'page-alias' })
    expect(calls[1]?.params).toEqual({
      worktree: 'wt-1',
      tabId: 'tab-1',
      color: null,
      isPinned: false
    })
    expect(JSON.parse(lines.join('\n')).result).toEqual({
      browserPageId: 'page-1',
      color: null,
      isPinned: false
    })
  })

  it('reports the created page when applying properties fails', async () => {
    const calls: RpcCall[] = []
    const error = await runCli(
      [
        'browser',
        'tab',
        'create',
        '--worktree',
        'wt-1',
        '--color',
        'red',
        '--pinned',
        '--environment',
        'prod'
      ],
      calls,
      { failProps: true }
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('The tab was created as page-1')
    expect((error as Error).message).toContain(
      'browser tab set --environment prod --page page-1 --color'
    )
    expect((error as Error).message).toContain('#ef4444')
    expect((error as Error).message).toContain('--pinned true')
  })

  it('never echoes a pairing code in the recovery command', async () => {
    const calls: RpcCall[] = []
    const error = await runCli(
      [
        'browser',
        'tab',
        'create',
        '--worktree',
        'wt-1',
        '--color',
        'red',
        '--pairing-code',
        'top-secret'
      ],
      calls,
      { failProps: true }
    ).catch((caught: unknown) => caught)
    expect((error as Error).message).toContain('browser tab set --pairing-code <same code>')
    expect((error as Error).message).not.toContain('top-secret')
  })

  it('directs desktop-owned property refusals to the desktop tab bar instead of retrying tab set', async () => {
    const calls: RpcCall[] = []
    const desktopRefusal = () =>
      new RuntimeRpcFailureError({
        id: 'rpc-2',
        ok: false,
        error: {
          code: 'runtime_error',
          message:
            'Tab color, pin, and view mode edits are unavailable while a desktop window owns the layout'
        },
        _meta: { runtimeId: 'rt-9' }
      })
    const createError = await runCli(
      ['browser', 'tab', 'create', '--worktree', 'wt-1', '--color', 'red'],
      calls,
      { failProps: desktopRefusal() }
    ).catch((caught: unknown) => caught)
    expect(createError).toBeInstanceOf(RuntimeRpcFailureError)
    expect((createError as Error).message).toContain('The tab was created as page-1')
    expect((createError as Error).message).toContain('desktop tab bar')
    expect((createError as Error).message).not.toContain('orca browser tab set')
    expect((createError as RuntimeRpcFailureError).response.error.message).toContain(
      'desktop tab bar'
    )

    const setCalls: RpcCall[] = []
    const setError = await runCli(
      ['browser', 'tab', 'set', '--page', 'page-1', '--color', 'red'],
      setCalls,
      { failProps: desktopRefusal() }
    ).catch((caught: unknown) => caught)
    expect(setError).toBeInstanceOf(RuntimeRpcFailureError)
    expect((setError as Error).message).toContain('desktop tab bar')
    expect((setError as RuntimeRpcFailureError).response.error.message).toContain('desktop tab bar')
  })

  it('keeps the runtime failure envelope when reporting the created page', async () => {
    const calls: RpcCall[] = []
    const failure = new RuntimeRpcFailureError({
      id: 'rpc-1',
      ok: false,
      error: { code: 'runtime_error', message: 'setTabProps failed' },
      _meta: { runtimeId: 'rt-9' }
    })
    const error = await runCli(
      ['browser', 'tab', 'create', '--worktree', 'wt-1', '--color', 'red', '--json'],
      calls,
      { failProps: failure }
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(RuntimeRpcFailureError)
    expect((error as RuntimeRpcFailureError).response.id).toBe('rpc-1')
    expect((error as RuntimeRpcFailureError).response._meta?.runtimeId).toBe('rt-9')
    expect((error as RuntimeRpcFailureError).message).toContain('The tab was created as page-1')
    expect((error as RuntimeRpcFailureError).message).toContain(
      'orca browser tab set --page page-1 --color'
    )
    expect((error as RuntimeRpcFailureError).response.error.message).toContain(
      'The tab was created as page-1'
    )
    expect((error as RuntimeRpcFailureError).response.error.message).toContain(
      'orca browser tab set --page page-1 --color'
    )
  })

  it('rejects an empty tab set and headless tab color before sending RPC', async () => {
    const calls: RpcCall[] = []
    await expect(
      runCli(['browser', 'tab', 'set', '--page', 'page-1'], calls)
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(
      runCli(
        ['browser', 'tab', 'create', '--worktree', 'wt-1', '--color', 'red', '--headless'],
        calls
      )
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(calls).toEqual([])
  })
})

import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { botFallbackFields } from '../../shared/bots/bot-fallback-agents'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

it('sets and shows a bot’s fallback mode: shared, its own list, or off', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-fallback-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-fallback-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-fallback-test-runtime'
  let bot: Pick<
    Bot,
    'id' | 'name' | 'agent' | 'fallbackMode' | 'fallbackAgents' | 'fallbackEntries' | 'lastFallback'
  > = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'claude'
  }
  const seen: BotUpdateParams['updates'][] = []
  let settingsFail = false
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string; params?: BotUpdateParams } = JSON.parse(input)
      const meta = { id: request.id, _meta: { runtimeId } }
      if (request.method === 'bots.update') {
        const updates = request.params!.updates
        seen.push(updates)
        const {
          fallbackMode: _mode,
          fallbackAgents: _list,
          fallbackEntries: _entries,
          ...rest
        } = bot
        bot = {
          ...rest,
          ...botFallbackFields(
            updates.fallbackMode,
            updates.fallbackEntries ?? updates.fallbackAgents
          )
        }
      }
      if (request.method === 'settings.get' && settingsFail) {
        const error = { code: 'internal_error', message: 'Fixture settings unavailable' }
        socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
        return
      }
      const result =
        request.method === 'bots.list'
          ? { bots: [bot] }
          : request.method === 'settings.get'
            ? { settings: { sharedFallbackAgents: ['claude', 'grok', 'kimi'] } }
            : { bot }
      socket.end(`${JSON.stringify({ ...meta, ok: true, result })}\n`)
    })
  })
  const originalExitCode = process.exitCode
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
    const run = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain([...args, '--bot', bot.name, '--environment', 'local'], profile)
      return String(output.mock.lastCall![0])
    }

    expect(await run('bot', 'show')).toContain(
      'fallback agents: the shared list (in order, after claude): grok, kimi.'
    )

    expect(await run('bot', 'set', '--fallback', 'codex, claude, gemini')).toContain(
      'fallback agents: its own list (in order, after claude): codex, gemini.'
    )
    expect(seen.at(-1)).toEqual({
      fallbackMode: 'own',
      fallbackAgents: ['codex', 'claude', 'gemini']
    })

    await run('bot', 'set', '--fallback', 'codex,codex')
    expect(process.exitCode).toBe(1)
    await run('bot', 'set', '--fallback', 'nope')
    expect(process.exitCode).toBe(1)
    await run('bot', 'set', '--fallback', 'gemini:opus')
    expect(process.exitCode).toBe(1)
    await run('bot', 'set', '--fallback', 'gemini:gemini-2.5-pro@high')
    expect(process.exitCode).toBe(1)
    expect(seen).toHaveLength(1)

    expect(await run('bot', 'set', '--fallback', 'claude:opus@high,claude:sonnet,codex')).toContain(
      'fallback agents: its own list (in order, after claude): claude:opus@high, claude:sonnet, codex.'
    )
    expect(seen.at(-1)).toEqual({
      fallbackMode: 'own',
      fallbackAgents: ['claude', 'codex'],
      fallbackEntries: [
        { agent: 'claude', model: 'opus', effort: 'high' },
        { agent: 'claude', model: 'sonnet' },
        { agent: 'codex' }
      ]
    })
    expect(JSON.parse(await run('bot', 'show', '--json')).result).toMatchObject({
      effectiveFallbackAgents: ['claude:opus@high', 'claude:sonnet', 'codex']
    })

    expect(await run('bot', 'set', '--fallback', 'none')).toContain(
      'fallback agents: off, so a usage limit never moves its chat off claude.'
    )
    expect(seen.at(-1)).toEqual({ fallbackMode: 'off' })
    expect(bot.fallbackAgents).toBeUndefined()

    await run('bot', 'set', '--fallback', 'shared')
    expect(seen.at(-1)).toEqual({ fallbackMode: 'shared' })
    expect(JSON.parse(await run('bot', 'show', '--json')).result).toMatchObject({
      fallbackMode: 'shared',
      effectiveFallbackAgents: ['grok', 'kimi']
    })

    settingsFail = true
    expect(JSON.parse(await run('bot', 'show', '--json')).result).toMatchObject({
      fallbackMode: 'shared',
      sharedFallbackAgents: null,
      effectiveFallbackAgents: null
    })
    await run('bot', 'set', '--fallback', 'none')
    expect(JSON.parse(await run('bot', 'show', '--json')).result).toMatchObject({
      fallbackMode: 'off',
      effectiveFallbackAgents: []
    })
  } finally {
    output.mockRestore()
    vi.unstubAllEnvs()
    process.exitCode = originalExitCode
    server.close()
  }
})

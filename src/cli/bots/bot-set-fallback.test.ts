import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

it('sets and shows a bot’s ordered fallback agents', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-fallback-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-fallback-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-fallback-test-runtime'
  const bot: Pick<Bot, 'id' | 'name' | 'agent' | 'fallbackAgents' | 'lastFallback'> = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'claude'
  }
  const seen: BotUpdateParams['updates'][] = []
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
        seen.push(request.params!.updates)
        const list = request.params!.updates.fallbackAgents ?? []
        if (list.length > 0) {
          bot.fallbackAgents = list
        } else {
          delete bot.fallbackAgents
        }
      }
      const result = request.method === 'bots.list' ? { bots: [bot] } : { bot }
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

    expect(await run('bot', 'set', '--fallback', 'codex, gemini')).toContain(
      'fallback agents (in order, after claude): codex, gemini.'
    )
    expect(seen.at(-1)).toEqual({ fallbackAgents: ['codex', 'gemini'] })
    expect(await run('bot', 'show')).toContain(
      'fallback agents (in order, after claude): codex, gemini.'
    )

    await run('bot', 'set', '--fallback', 'claude')
    expect(process.exitCode).toBe(1)
    await run('bot', 'set', '--fallback', 'nope')
    expect(process.exitCode).toBe(1)
    expect(seen).toHaveLength(1)

    expect(await run('bot', 'set', '--fallback', 'none')).toContain('fallback agents: none')
    expect(seen.at(-1)).toEqual({ fallbackAgents: [] })
    expect(await run('bot', 'show')).toContain('stops when claude hits a usage limit')
  } finally {
    output.mockRestore()
    vi.unstubAllEnvs()
    process.exitCode = originalExitCode
    server.close()
  }
})

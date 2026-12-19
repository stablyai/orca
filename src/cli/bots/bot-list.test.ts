import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { BotRosterEntry } from '../../shared/bot-roster'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

it('shows configured, default and unknown model states in text and JSON', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-list-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-list-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-list-test-runtime'
  const validBots: BotRosterEntry[] = [
    {
      id: 'bot:model-effort',
      name: 'Model bot',
      agent: 'claude',
      paused: false,
      specialty: 'Runs on a chosen model',
      launch: { model: 'opencode-go/deepseek-v4.1-flash', options: { effort: 'high' } },
      linked: []
    },
    {
      id: 'bot:model',
      name: 'Default effort bot',
      agent: 'codex',
      paused: false,
      specialty: null,
      launch: { model: 'openai/gpt-5.4' },
      linked: []
    },
    {
      id: 'bot:default',
      name: 'Plain bot',
      agent: 'pi',
      paused: false,
      specialty: null,
      launch: null,
      linked: []
    },
    {
      id: 'bot:unknown',
      name: 'Undisclosed bot',
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: []
    }
  ]
  const malformedBots = [
    {
      id: 'bot:bad-model',
      name: 'Bad model bot',
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: [],
      launch: { model: 7, options: { effort: 'high' } }
    },
    {
      id: 'bot:bad-effort',
      name: 'Bad effort bot',
      agent: 'codex',
      paused: false,
      specialty: null,
      linked: [],
      launch: { model: 'valid/model', options: { effort: { level: 'high' } } }
    },
    {
      id: 'bot:bad-shape',
      name: 'Bad shape bot',
      agent: 'pi',
      paused: false,
      specialty: null,
      linked: [],
      launch: 'fast'
    },
    {
      id: 'bot:extra-field',
      name: 'Extra field bot',
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: [],
      launch: { model: 'valid/model', unexpected: true }
    }
  ]
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string } = JSON.parse(input)
      const meta = { id: request.id, _meta: { runtimeId } }
      if (request.method === 'bots.roster') {
        socket.end(
          `${JSON.stringify({ ...meta, ok: true, result: { bots: [...validBots, ...malformedBots] } })}\n`
        )
        return
      }
      socket.end(
        `${JSON.stringify({ ...meta, ok: false, error: { code: 'internal_error', message: 'Unexpected fixture method' } })}\n`
      )
    })
  })
  const originalExitCode = process.exitCode
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  // Any of these makes the client remote instead of using the disposable local runtime.
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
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

    const list = async (json: boolean): Promise<string> => {
      process.exitCode = undefined
      output.mockClear()
      await runCliMain(json ? ['bot', 'list', '--json'] : ['bot', 'list'], profile)
      return String(output.mock.lastCall?.[0] ?? '')
    }

    const json = JSON.parse(await list(true))
    expect(json.result.bots).toEqual([
      ...validBots,
      ...malformedBots.map(({ launch: _launch, ...bot }) => bot)
    ])

    const text = await list(false)
    expect(text).toContain('  Model: "opencode-go/deepseek-v4.1-flash" (effort "high")')
    expect(text).toContain('  Model: "openai/gpt-5.4" (effort default)')
    expect(text).toContain('  Model: default')
    expect(text).toContain('"bot:Bad model bot" (claude)')
    expect(text).toContain('"bot:Bad effort bot" (codex)')
    expect(text).toContain('"bot:Bad shape bot" (pi)')
    expect(text).toContain('"bot:Extra field bot" (claude)')
    expect(text).not.toContain('"valid/model"')
    expect(text.split('\n').filter((line) => line === '  Model: unknown')).toHaveLength(5)
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

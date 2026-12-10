import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

it('pins the Claude account alone or together with a launch choice, in one update', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-account-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-account-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-account-test-runtime'
  const bot = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'claude',
    launch: { model: 'fixture-old-model' }
  }
  const updates: BotUpdateParams['updates'][] = []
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
      const reply = (result: unknown) =>
        socket.end(`${JSON.stringify({ ...meta, ok: true, result })}\n`)
      if (request.method === 'bots.list') {
        reply({ bots: [bot] })
      } else if (request.method === 'accounts.list') {
        reply({
          claude: {
            accounts: [{ id: 'acct-work', email: 'work@example.test', displayName: 'Work' }]
          },
          codex: { accounts: [] }
        })
      } else if (request.method === 'bots.update' && request.params) {
        updates.push(request.params.updates)
        if (request.params.updates.setupEdit?.model) {
          Object.assign(bot, { launch: { model: request.params.updates.setupEdit.model } })
        }
        reply({ bot })
      } else {
        const error = { code: 'internal_error', message: `Unexpected ${request.method}` }
        socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
      }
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
    const set = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(
        ['bot', 'set', '--bot', bot.name, '--environment', 'local', '--json', ...args],
        profile
      )
      return JSON.parse(output.mock.lastCall![0])
    }

    expect(await set('--claude-account', 'Work')).toMatchObject({ ok: true })
    expect(await set('--claude-account', 'none')).toMatchObject({ ok: true })
    expect(
      await set('--model', 'fixture-new-model', '--claude-account', 'work@example.test')
    ).toMatchObject({ ok: true })
    expect(updates).toEqual([
      { claudeAccountId: 'acct-work' },
      { claudeAccountId: null },
      { setupEdit: { model: 'fixture-new-model' }, claudeAccountId: 'acct-work' }
    ])
    expect(await set('--claude-account', '')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('--claude-account') }
    })
    for (const launchFlag of ['--model', '--effort']) {
      expect(await set(launchFlag, '', '--claude-account', 'Work')).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    expect(updates).toHaveLength(3)
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

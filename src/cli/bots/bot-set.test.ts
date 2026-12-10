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

type FixtureBot = {
  id: string
  name: string
  agent: string
  launch: { model: string; options: Record<string, string> }
  fallbackModel?: string
}

it('changes only the requested launch choices and preserves them when an edit is refused', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-test-runtime'
  const bot: FixtureBot = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'pi',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } }
  }
  let updateRefused = false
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
      if (request.method === 'bots.list') {
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots: [bot] } })}\n`)
        return
      }
      const updates = request.params?.updates
      if (
        request.method === 'bots.update' &&
        request.params?.botId === bot.id &&
        (updates?.launch || updates?.fallbackModel !== undefined) &&
        !updateRefused
      ) {
        Object.assign(bot, updates.launch ? { launch: updates.launch } : {})
        if (updates.fallbackModel !== undefined) {
          bot.fallbackModel = updates.fallbackModel ?? undefined
        }
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
        return
      }
      const error = { code: 'internal_error', message: 'Fixture host refused the update' }
      socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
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

    await set('--model', 'fixture/new-model')
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'low' } })
    await set('--effort', 'high')
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'high' } })

    expect(await set()).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(await set('--model', 'bare-model')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('provider/id') }
    })
    for (const blank of ['', ' ']) {
      const invalidChoice = { ok: false, error: { code: 'invalid_argument' } }
      expect(await set('--model', blank, '--effort', 'medium')).toMatchObject(invalidChoice)
      expect(await set('--model', 'fixture/other-model', '--effort', blank)).toMatchObject(
        invalidChoice
      )
    }
    await set('--fallback-model', 'fixture/backup-model')
    expect(bot).toMatchObject({
      launch: { model: 'fixture/new-model', options: { effort: 'high' } },
      fallbackModel: 'fixture/backup-model'
    })
    expect(
      await set('--fallback-model', 'fixture/backup-model', '--no-fallback-model')
    ).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    // An empty operand is refused, not read as an absent flag.
    for (const other of [['--no-fallback-model'], ['--effort', 'low']]) {
      expect(await set('--fallback-model', '', ...other)).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument' }
      })
    }
    expect(bot).toMatchObject({
      launch: { options: { effort: 'high' } },
      fallbackModel: 'fixture/backup-model'
    })
    await set('--no-fallback-model')
    expect(bot.fallbackModel).toBeUndefined()
    updateRefused = true
    expect(await set('--effort', 'medium')).toMatchObject({
      ok: false,
      error: { message: 'Fixture host refused the update' }
    })
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'high' } })
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

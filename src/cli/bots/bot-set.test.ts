import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BotUpdate, type BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runCliMain } from '../cli-main'

it('changes only the requested agent and launch choices and preserves them when an edit is refused', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-test-runtime'
  const bot: { id: string; name: string; agent: string; launch?: unknown } = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'pi',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } }
  }
  let updateRefused = false
  let sent: BotUpdateParams['updates'] | undefined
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
      // Parsed as the host's bots.update parses it, so the CLI can only send what a host accepts.
      const updates = BotUpdate.safeParse(request.params).data?.updates
      if (
        request.method === 'bots.update' &&
        request.params?.botId === bot.id &&
        updates &&
        !updateRefused
      ) {
        sent = updates
        const { agent, launch } = updates
        if (agent) {
          bot.agent = agent
        }
        if (launch) {
          bot.launch = launch
        } else {
          delete bot.launch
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

    const refusedAgent = { ok: false, error: { code: 'invalid_argument' } }
    for (const agent of ['not-an-agent', 'bot']) {
      expect(await set('--agent', agent)).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('codex') }
      })
    }
    expect(await set('--agent', '')).toMatchObject(refusedAgent)
    expect(await set('--agent', 'bot', '--model', 'fixture/x')).toMatchObject(refusedAgent)
    expect(bot).toMatchObject({ agent: 'pi', launch: { model: 'fixture/new-model' } })

    // The same agent keeps its launch and takes the new choice.
    await set('--agent', 'pi', '--effort', 'medium')
    expect(bot.launch).toEqual({ model: 'fixture/new-model', options: { effort: 'medium' } })

    // Another agent alone starts on its own defaults, never on the old agent's model.
    await set('--agent', 'codex')
    expect(sent).toEqual({ agent: 'codex', launch: null })
    expect(bot).not.toHaveProperty('launch')

    // Choices passed with --agent are checked against the new agent and saved together.
    expect(await set('--agent', 'pi', '--model', 'bare-model')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('provider/id') }
    })
    expect(bot).toMatchObject({ agent: 'codex' })
    await set('--agent', 'pi', '--model', 'fixture/pi-model', '--effort', 'high')
    expect(sent).toEqual({
      agent: 'pi',
      launch: { model: 'fixture/pi-model', options: { effort: 'high' } }
    })
    await set('--agent', 'codex', '--effort', 'xhigh')
    expect(sent).toEqual({ agent: 'codex', launch: { options: { effort: 'xhigh' } } })

    // A model bare on pi is fine on an agent that takes bare ids.
    await set('--model', 'gpt-5.4')
    expect(bot.launch).toEqual({ model: 'gpt-5.4', options: { effort: 'xhigh' } })

    updateRefused = true
    expect(await set('--effort', 'medium')).toMatchObject({
      ok: false,
      error: { message: 'Fixture host refused the update' }
    })
    expect(bot).toMatchObject({
      agent: 'codex',
      launch: { model: 'gpt-5.4', options: { effort: 'xhigh' } }
    })
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

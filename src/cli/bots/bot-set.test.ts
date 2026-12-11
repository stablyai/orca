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

it('changes only the requested launch choices and preserves them when an edit is refused', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-test-runtime'
  const bot: {
    id: string
    name: string
    agent: string
    launch?: { model?: string; options?: Record<string, string> }
    migratingAutomationsFrom?: string[]
  } = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'pi',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } }
  }
  let updateRefused = false
  let nextFailedAutomations = 0
  const agentUpdates: { agent?: string; launch?: unknown }[] = []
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
      const launch = request.params?.updates.launch
      const agent = request.params?.updates.agent
      if (
        request.method === 'bots.update' &&
        request.params?.botId === bot.id &&
        (launch || agent) &&
        !updateRefused
      ) {
        agentUpdates.push({ agent, launch })
        const previousAgent = bot.agent
        Object.assign(bot, {
          ...(agent ? { agent } : {}),
          ...(launch !== undefined
            ? { launch }
            : agent && agent !== previousAgent
              ? { launch: undefined }
              : {})
        })
        if (nextFailedAutomations > 0) {
          bot.migratingAutomationsFrom = [previousAgent]
        } else {
          delete bot.migratingAutomationsFrom
        }
        const failedAutomations = nextFailedAutomations
        nextFailedAutomations = 0
        socket.end(
          `${JSON.stringify({
            ...meta,
            ok: true,
            result: {
              bot,
              movedAutomations: 2,
              ...(failedAutomations ? { failedAutomations } : {})
            }
          })}\n`
        )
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
    const setText = async (...args: string[]) => {
      process.exitCode = undefined
      await runCliMain(
        ['bot', 'set', '--bot', bot.name, '--environment', 'local', ...args],
        profile
      )
      return String(output.mock.lastCall![0])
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
    expect(await set('--agent', 'nonesuch')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    agentUpdates.length = 0
    for (const blank of [
      ['--agent', 'bot'],
      ['--agent', ''],
      ['--agent', 'pi', '--model', ''],
      ['--agent', 'pi', '--effort', '']
    ]) {
      expect(await set(...blank)).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
    expect(await set('--agent', 'pi')).toMatchObject({ result: { bot: { agent: 'pi' } } })
    expect(agentUpdates).toEqual([])
    expect(await set('--agent', 'codex')).toMatchObject({
      ok: true,
      result: { movedAutomations: 2 }
    })
    expect(agentUpdates).toEqual([{ agent: 'codex' }])
    expect(
      await set('--agent', 'pi', '--model', 'fixture/new-model', '--effort', 'high')
    ).toMatchObject({ ok: true })
    expect(agentUpdates[1]).toEqual({
      agent: 'pi',
      launch: { model: 'fixture/new-model', options: { effort: 'high' } }
    })

    // Partial failure tells the user to rerun, and rerunning with the same agent finishes the move.
    nextFailedAutomations = 1
    expect(await setText('--agent', 'codex')).toContain(
      '1 automation could not move; rerun the command to finish.'
    )
    expect(bot.migratingAutomationsFrom).toEqual(['pi'])
    expect(await setText('--agent', 'codex')).toBe('Finished moving 2 pinned automations to codex.')
    expect(bot.migratingAutomationsFrom).toBeUndefined()

    Object.assign(bot, {
      agent: 'pi',
      launch: { model: 'fixture/new-model', options: { effort: 'high' } }
    })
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

import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PNG } from 'pngjs'
import type { BotAgent } from '../../shared/bot-types'
import { mergeBotAgentSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import type { BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import type { BotAvatarUploadParams } from '../../shared/rpc-contract/bot-avatar-params'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { resolveRuntimeMethodTimeoutMs } from '../runtime/connection/runtime-request-timeout'
import { runCliMain } from '../cli-main'
import { BOT_AVATAR_CLI_MAX_BYTES } from './bot-avatar-file'

it('sends atomic setupEdit for agent/model/effort, handles resets and older-host refusal, uploads avatars, and preserves state on refusal', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-bot-set-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-bot-set-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'bot-set-test-runtime'
  const bot: {
    id: string
    name: string
    agent: BotAgent
    launch?: BotLaunch
    avatar?: string
    avatarRevision?: number
    avatarRevisionEpoch?: string
  } = {
    id: 'bot:fixture',
    name: 'Fixture bot',
    agent: 'pi',
    launch: { model: 'fixture/old-model', options: { effort: 'low' } },
    avatarRevision: 3,
    avatarRevisionEpoch: randomUUID()
  }
  let hostMode: 'ok' | 'refuse' | 'older-host' = 'ok'
  let changeAfterList = false
  const seenUpdates: BotUpdateParams['updates'][] = []
  const uploads: BotAvatarUploadParams[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: {
        id: string
        method: string
        params?: BotUpdateParams & BotAvatarUploadParams
      } = JSON.parse(input)
      const meta = { id: request.id, _meta: { runtimeId } }
      const upload = request.params
      if (request.method === 'status.get') {
        const capabilities = hostMode === 'older-host' ? [] : ['bots.avatar-revision.v3']
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { capabilities } })}\n`)
        return
      }
      if (request.method === 'bots.avatar.upload' && upload) {
        uploads.push(upload)
        const changed =
          upload.expectedAvatarRevision !== bot.avatarRevision ||
          upload.expectedAvatarEpoch !== bot.avatarRevisionEpoch
        if (changed) {
          const error = { code: 'bot_avatar_changed', message: 'bot_avatar_changed' }
          socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
          return
        }
        Object.assign(bot, { avatar: 'upload:x', avatarRevision: (bot.avatarRevision ?? 0) + 1 })
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
        return
      }
      if (request.method === 'bots.list') {
        socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bots: [bot] } })}\n`)
        if (changeAfterList) {
          bot.avatarRevision = (bot.avatarRevision ?? 0) + 1
        }
        return
      }
      if (request.method === 'bots.update' && request.params?.botId === bot.id) {
        seenUpdates.push(request.params.updates)
        if (hostMode === 'older-host') {
          const error = { code: 'invalid_argument', message: 'Unrecognized key: "setupEdit"' }
          socket.end(`${JSON.stringify({ ...meta, ok: false, error })}\n`)
          return
        }
        const edit = request.params.updates.setupEdit
        if (edit && hostMode === 'ok') {
          const merged = mergeBotAgentSetup(bot, edit)
          if (merged.ok) {
            bot.agent = merged.setup.agent ?? bot.agent
            if (merged.setup.launch) {
              bot.launch = merged.setup.launch
            } else {
              delete bot.launch
            }
            socket.end(`${JSON.stringify({ ...meta, ok: true, result: { bot } })}\n`)
            return
          }
        }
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

    expect(await set('--effort', 'default')).toMatchObject({ ok: true })
    expect(bot.launch).toEqual({ model: 'fixture/new-model' })

    expect(await set('--model', 'DEFAULT')).toMatchObject({ ok: true })
    expect(bot.launch).toBeUndefined()

    expect(await set('--agent', 'codex', '--model', 'gpt-5.4', '--effort', 'high')).toMatchObject({
      ok: true,
      result: { bot: { agent: 'codex', launch: { model: 'gpt-5.4', options: { effort: 'high' } } } }
    })

    // Human output includes updated default scope, agent, and model.
    process.exitCode = undefined
    await runCliMain(
      ['bot', 'set', '--bot', bot.name, '--environment', 'local', '--agent', 'claude'],
      profile
    )
    expect(output.mock.lastCall![0]).toBe(
      "Updated Fixture bot's default for future chats and automations to claude with the default model. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn."
    )
    expect(bot).toMatchObject({ agent: 'claude' })
    expect(bot.launch).toBeUndefined()

    // Validation errors.
    expect(await set()).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(await set('--agent', 'bot')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('automations') }
    })
    expect(await set('--agent', 'not-a-real-agent')).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('claude') }
    })
    for (const blank of ['', ' ']) {
      const invalidChoice = { ok: false, error: { code: 'invalid_argument' } }
      expect(await set('--agent', blank)).toMatchObject(invalidChoice)
      expect(await set('--model', blank, '--effort', 'medium')).toMatchObject(invalidChoice)
      expect(await set('--model', 'claude-sonnet-4-6', '--effort', blank)).toMatchObject(
        invalidChoice
      )
    }

    const picture = (width: number, height: number) => {
      const path = join(profile, `${width}x${height}-${randomUUID()}.png`)
      return writeFile(path, PNG.sync.write(new PNG({ width, height }))).then(() => path)
    }
    const square = await picture(512, 512)
    expect(await set('--avatar', square)).toMatchObject({ ok: true })
    expect(uploads.at(-1)).toMatchObject({ botId: bot.id, expectedAvatarRevision: 3 })
    expect(bot.avatarRevision).toBe(4)

    const refused = (code: string, text: string) => ({
      ok: false,
      error: { code, message: expect.stringContaining(text) }
    })
    const uploadCount = uploads.length
    expect(await set('--avatar', await picture(512, 400))).toMatchObject(
      refused('invalid_argument', '512x400')
    )
    expect(await set('--avatar', await picture(256, 256))).toMatchObject(
      refused('invalid_argument', '256x256')
    )
    const jpeg = join(profile, 'photo.jpg')
    await writeFile(jpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]))
    expect(await set('--avatar', jpeg)).toMatchObject(refused('invalid_argument', 'JPEG'))
    // A valid PNG padded after IEND to exactly `bytes`: the largest fits the real transport, one more is refused.
    const padded = async (bytes: number) => {
      const png = PNG.sync.write(new PNG({ width: 512, height: 512 }))
      const path = join(profile, `padded-${bytes}.png`)
      await writeFile(path, Buffer.concat([png, Buffer.alloc(bytes - png.byteLength)]))
      return path
    }
    expect(await set('--avatar', await padded(BOT_AVATAR_CLI_MAX_BYTES + 1))).toMatchObject(
      refused('invalid_argument', 'at most 572 KB')
    )
    expect(uploads.length).toBe(uploadCount)
    expect(await set('--avatar', await padded(BOT_AVATAR_CLI_MAX_BYTES))).toMatchObject({
      ok: true
    })
    expect(uploads.at(-1)!.png.length).toBe(Math.ceil(BOT_AVATAR_CLI_MAX_BYTES / 3) * 4)
    bot.avatarRevision = 4
    const uploadsAfterFit = uploads.length
    expect(await set('--avatar', join(profile, 'missing.png'))).toMatchObject(
      refused('invalid_argument', "Can't read")
    )
    expect(await set('--avatar')).toMatchObject(refused('invalid_argument', '--avatar'))
    expect(uploads.length).toBe(uploadsAfterFit)

    // Another window changed the picture between this read and the write: nothing is overwritten.
    changeAfterList = true
    expect(await set('--avatar', square)).toMatchObject(refused('bot_avatar_changed', 'changed'))
    expect(uploads.at(-1)).toMatchObject({ expectedAvatarRevision: 4 })
    expect(bot.avatarRevision).toBe(5)

    // Older paired host refusal: clear actionable update message and no unvalidated fallback write.
    const updatesBeforeOlder = seenUpdates.length
    hostMode = 'older-host'
    expect(await set('--agent', 'codex', '--avatar', square)).toMatchObject(
      refused('incompatible_runtime', 'revision-guarded bot picture uploads')
    )
    expect(seenUpdates.length).toBe(updatesBeforeOlder)
    expect(await set('--agent', 'codex')).toMatchObject({
      ok: false,
      error: { code: 'incompatible_runtime', message: expect.stringContaining('Update Orca') }
    })
    expect(seenUpdates.length).toBe(updatesBeforeOlder + 1)
    expect(bot.agent).toBe('claude')

    // Host refusal leaves bot state unchanged.
    hostMode = 'refuse'
    expect(await set('--effort', 'medium')).toMatchObject({
      ok: false,
      error: { message: 'Fixture host refused the update' }
    })
    expect(bot).toMatchObject({ agent: 'claude' })
    expect(bot.launch).toBeUndefined()

    // RPC timeout extends to catalog timeout for setupEdit/agent/non-null launch, not unrelated edits.
    expect(
      resolveRuntimeMethodTimeoutMs(
        'bots.update',
        { updates: { setupEdit: { agent: 'codex' } } },
        15_000
      )
    ).toBe(AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS)
    expect(
      resolveRuntimeMethodTimeoutMs('bots.update', { updates: { launch: null } }, 15_000)
    ).toBe(15_000)

    const ev = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: 's-local' })
    const evFor = (remote: boolean) =>
      ev.envelopeFor('bots.update', { remote, mutation: true, requestId: undefined })
    expect(evFor(false)).toEqual({
      orchestrationCompatibilityEvidence: { agentSessionId: 's-local' }
    })
    expect(evFor(true)).toEqual({})
  } finally {
    process.exitCode = originalExitCode
    output.mockRestore()
    vi.unstubAllEnvs()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

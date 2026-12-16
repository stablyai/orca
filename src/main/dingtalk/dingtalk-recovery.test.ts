import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DINGTALK_CLIENT_AUTH_FAILED } from '../../shared/connector-bot-dingtalk-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../shared/connectors/local-connector-host-contract'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_DINGTALK_METHODS } from '../runtime/rpc/methods/bots-dingtalk'
import { fakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { expectCredentialBytes, installTestSecretStore } from './__tests__/test-secret-store'
import { DingTalkCredentialStore } from './dingtalk-credential-store'
import { installDingTalkHost } from './dingtalk-host-install'

const damaged = Buffer.from([0, 255, 1])
const clientId = 'fixture-client'
const botId = 'fixture-bot'
const otherMember = {
  source: 'dingtalk',
  workspaceId: 'another-app',
  id: 'unrelated',
  name: 'Other'
}
const state = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.state')!
const manual = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.connectManual')!
const disconnect = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.disconnect')!
const start = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.startQr')!
const poll = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.pollQr')!
const finish = BOT_DINGTALK_METHODS.find((rpc) => rpc.name === 'bots.dingtalk.finishQr')!

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  _resetSecretStoreForTests()
})

async function withDamagedStore(
  linked: boolean,
  run: (fixture: {
    runtime: OrcaRuntimeService
    server: Awaited<ReturnType<typeof fakeDingTalkServer>>
    store: DingTalkCredentialStore
  }) => Promise<void>,
  otherLinked = false
) {
  vi.stubEnv('ORCA_DINGTALK_CONNECTOR', '1')
  installTestSecretStore()
  const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-recovery-'))
  await mkdir(join(directory, 'dingtalk'))
  const store = new DingTalkCredentialStore(join(directory, 'dingtalk', 'apps.enc'))
  await writeFile(store.path, damaged)
  const runtime = new OrcaRuntimeService()
  let bot = makeTestBot({
    id: botId,
    dingtalkApp: linked ? { clientId } : undefined,
    members: [
      otherMember,
      { source: 'dingtalk', workspaceId: clientId, id: 'staff', name: 'Staff' }
    ]
  })
  const others = otherLinked
    ? [makeTestBot({ id: 'second', dingtalkApp: { clientId: 'another-app' } })]
    : []
  const getBots = () => [bot, ...others]
  vi.spyOn(runtime.bots, 'list').mockImplementation(getBots)
  const server = await fakeDingTalkServer()
  const stop = installDingTalkHost(
    runtime,
    directory,
    {
      getBots,
      updateBot: async (_id, edit) => {
        const { dingtalkApp, members } = edit(bot)
        bot = { ...bot, dingtalkApp, members: members ?? bot.members }
        return bot
      },
      seam: () => null,
      host: () => ({}),
      changed: () => {},
      http: { baseUrl: server.url, fetch },
      allowLoopback: true
    },
    () => true
  )
  try {
    await run({ runtime, server, store })
  } finally {
    stop()
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
}

it('keeps damaged credentials on failed validation, then reconnects and requires owner pairing', async () => {
  await withDamagedStore(true, async ({ runtime, server, store }) => {
    const ctx = { runtime }
    expect(await state.handler(undefined, ctx)).toEqual({
      ok: false,
      error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
    })
    server.reply('/v1.0/gateway/connections/open', {
      status: 400,
      json: { code: 'invalidClientIdOrSecret' }
    })
    const credentials = { botId, clientId, clientSecret: 'fixture-secret' }
    expect(await manual.handler(credentials, ctx)).toEqual({
      ok: false,
      error: DINGTALK_CLIENT_AUTH_FAILED
    })
    await expectCredentialBytes(store.path, damaged)
    expect(await manual.handler(credentials, ctx)).toMatchObject({ ok: true })
    expect(await state.handler(undefined, ctx)).toMatchObject({
      ok: true,
      value: [{ botId, clientId, pairingCode: expect.any(String) }]
    })
    expect(await store.list()).toMatchObject([credentials])
    expect((await readFile(store.path)).includes(credentials.clientSecret)).toBe(false)
  })
})

it('can register through a failed host without touching its ciphertext before QR confirmation', async () => {
  await withDamagedStore(false, async ({ runtime, server, store }) => {
    const ctx = { runtime }
    server.reply('/app/registration/init', { json: { nonce: 'fixture-nonce' } })
    server.reply('/app/registration/begin', {
      json: {
        device_code: 'fixture-device',
        verification_uri_complete: 'https://scan.dingtalk.com/demo'
      }
    })
    server.reply('/app/registration/poll', {
      json: {
        status: ' success ',
        client_id: clientId,
        client_secret: 'fixture-secret',
        user_id: 'owner',
        robot_name: 'Demo robot'
      }
    })
    const result = await start.handler({ botId }, ctx)
    if (!result.ok) {
      throw new Error(result.error)
    }
    const { id } = result.value
    expect(await poll.handler({ id }, ctx)).toEqual({ ok: true, value: 'ready' })
    await expectCredentialBytes(store.path, damaged)
    expect(await finish.handler({ id }, ctx)).toMatchObject({ ok: true })
    const linked = { botId, clientId, ownerStaffId: 'owner', robotName: 'Demo robot' }
    expect(await store.list()).toMatchObject([linked])
    expect(runtime.bots.list()[0].dingtalkApp).toEqual({ clientId })
    expect(await state.handler(undefined, ctx)).toMatchObject({
      ok: true,
      value: [{ ...linked, pairingCode: undefined }]
    })
    const gateway = server.requests.find((entry) => entry.path.endsWith('/open'))
    expect(gateway?.body).not.toHaveProperty('robotName')
    expect(gateway?.body).not.toHaveProperty('ownerStaffId')
    expect(await manual.handler({ botId, clientId, clientSecret: 'rotated' }, ctx)).toMatchObject({
      ok: true
    })
    expect(await store.list()).toMatchObject([{ ...linked, clientSecret: 'rotated' }])
  })
})

it('clears the last damaged link on disconnect, preserving other apps’ members', async () => {
  await withDamagedStore(true, async ({ runtime, store }) => {
    expect(await disconnect.handler({ botId: 'unknown' }, { runtime })).toMatchObject({ ok: true })
    await expectCredentialBytes(store.path, damaged)
    expect(await disconnect.handler({ botId }, { runtime })).toMatchObject({ ok: true })
    await expect(readFile(store.path)).rejects.toMatchObject({ code: 'ENOENT' })
    const [bot] = runtime.bots.list()
    expect(bot.dingtalkApp).toBeUndefined()
    expect(bot.members).toEqual([otherMember])
    expect(await state.handler(undefined, { runtime })).toEqual({ ok: true, value: [] })
  })
})

it('does not erase shared ciphertext when another bot still needs its credentials', async () => {
  await withDamagedStore(
    true,
    async ({ runtime, store }) => {
      expect(await disconnect.handler({ botId }, { runtime })).toMatchObject({ ok: true })
      const [removed, remaining] = runtime.bots.list()
      expect(removed.dingtalkApp).toBeUndefined()
      expect(remaining.dingtalkApp).toEqual({ clientId: 'another-app' })
      await expectCredentialBytes(store.path, damaged)
    },
    true
  )
})

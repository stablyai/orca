import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../bots/db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from '../bots/db-worker/bots-db-worker-protocol'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import { FeishuLocalHost } from './feishu-local-host'
import { FeishuQrAuth } from './feishu-qr-auth'
import { feishuStore } from './feishu-store-ops'

const APP_ID = 'cli_0123456789abcdef'
const OTHER_SECRET = 'cli_0011223344556677'
const AUTH_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/qr?code=1'
const SCOPE = 'profile'
const roots: string[] = []
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  _resetSecretStoreForTests()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function useSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plainText) => Buffer.from(`sealed:${plainText}`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  })
}

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-feishu-host-'))
  roots.push(root)
  return root
}

function runtimeWith(client: BotsDbWorkerClient, botIds: string[]): OrcaRuntimeService {
  const runtime = {
    botsDb: client,
    bots: {
      enabled: () => true,
      list: () => botIds.map((id) => ({ id, agent: 'pi', paused: false }))
    },
    onBotsWritten: () => () => {},
    notifyBotsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests reach only the host's bots DB, bot list/enabled, write subscription and change notice.
  return runtime as unknown as OrcaRuntimeService
}

function worker(
  handle: (request: BotsDbWorkerRequest) => unknown = handleBotsDbRequest
): BotsDbWorkerClient {
  const client = new BotsDbWorkerClient(inProcessWorker(handle).factory)
  cleanups.push(() => {
    client.dispose()
    closeBotsDbStores()
  })
  return client
}

describe('FeishuLocalHost state', () => {
  it('returns the restored connection when state is read while restore is still running', async () => {
    useSecretStore()
    let releaseBindings: () => void = () => {}
    let enteredBindings: () => void = () => {}
    const bindingsGate = new Promise<void>((resolve) => {
      releaseBindings = resolve
    })
    const entered = new Promise<void>((resolve) => {
      enteredBindings = resolve
    })
    const client = worker(async (request) => {
      if (request.store === 'feishu' && request.op === 'bindings') {
        enteredBindings()
        await bindingsGate
      }
      return handleBotsDbRequest(request)
    })
    const root = await tempRoot()
    const file = join(root, 'feishu-local.sqlite')
    await feishuStore(client, file).add(SCOPE, 'bot-1', {
      name: 'personal-feishu',
      appId: APP_ID,
      brand: 'feishu',
      dmAllowlist: []
    })
    const host = new FeishuLocalHost(runtimeWith(client, ['bot-1']), root, join(root, SCOPE))

    const reading = host.state('bot-1')
    await entered
    releaseBindings()
    const state = await reading

    // Why: the snapshot bug returned off here because the restore had not launched the connection.
    expect(state).toMatchObject({
      status: 'expired',
      method: 'cli',
      profile: 'personal-feishu',
      appId: APP_ID
    })
    await host.stop()
  })

  it('throws when restore failed before state is read', async () => {
    useSecretStore()
    const client = worker()
    const root = await tempRoot()
    // A directory at the DB path makes the real inbox fail to open, so restore fails.
    await mkdir(join(root, 'feishu-local.sqlite'))
    const host = new FeishuLocalHost(runtimeWith(client, ['bot-1']), root, join(root, SCOPE))

    await expect(host.state('bot-1')).rejects.toThrow('Could not read Feishu bindings')
    await host.stop()
  })
})

describe('FeishuLocalHost connect', () => {
  it('reports a duplicate app without replacing the existing binding', async () => {
    useSecretStore()
    const client = worker()
    const root = await tempRoot()
    const store = feishuStore(client, join(root, 'feishu-local.sqlite'))
    const originalSecret = getSecretStore().encryptString('original-secret').toString('base64')
    const original = await store.add(SCOPE, 'bot-1', {
      appId: APP_ID,
      sealedSecret: originalSecret,
      dmAllowlist: []
    })
    const host = new FeishuLocalHost(
      runtimeWith(client, ['bot-1', 'bot-2']),
      root,
      join(root, SCOPE)
    )
    const logs: string[] = []
    const manager = new FeishuQrAuth({
      createSessionId: () => 'session-duplicate',
      register: async (options) => {
        options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
        return {
          client_id: APP_ID,
          client_secret: OTHER_SECRET,
          user_info: { tenant_brand: 'feishu' }
        }
      },
      connect: (bot, setup) => host.connect(bot, setup),
      log: (message) => logs.push(message)
    })

    expect(await manager.begin('bot-2')).toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(manager.status('bot-2', 'session-duplicate')).toMatchObject({
        status: 'error',
        error: 'already-connected',
        appId: APP_ID
      })
    )

    const bindings = await store.bindings(SCOPE)
    expect(bindings).toHaveLength(1)
    expect(bindings[0]).toMatchObject({ bot: 'bot-1', app: APP_ID, account: original.account })
    expect(await store.credential(original.account)).toBe(originalSecret)
    const status = JSON.stringify(manager.status('bot-2', 'session-duplicate'))
    expect(status).not.toContain('UNIQUE')
    expect(status).not.toContain(OTHER_SECRET)
    expect(logs.join(' ')).not.toContain('UNIQUE')
    expect(logs.join(' ')).not.toContain(OTHER_SECRET)
    await host.stop()
  })
})

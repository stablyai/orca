import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  type SecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../bots/db-worker/bots-db-worker-entry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import { FeishuLocalHost } from './feishu-local-host'
import { feishuStore } from './feishu-store-ops'

const APP_ID = 'cli_0123456789abcdef'
const SECRET = '{{SECRET_d2wlyx9h}}'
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

function secretStore(encrypt?: SecretStore['encryptStringAsync']): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plainText) => Buffer.from(`sealed:${plainText}`, 'utf8'),
    ...(encrypt ? { encryptStringAsync: encrypt } : {}),
    decryptString: (cipher) => cipher.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  })
}

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-feishu-lifecycle-'))
  roots.push(root)
  return root
}

function worker(): BotsDbWorkerClient {
  const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  cleanups.push(() => {
    client.dispose()
    closeBotsDbStores()
  })
  return client
}

type HostInternals = {
  opening: Promise<void>
  active: Map<string, unknown>
  failedRemovals: Set<string>
  qr: { register: unknown }
  connectBot: (bot: string, setup: unknown, options: unknown) => Promise<void>
}

function internals(host: FeishuLocalHost): HostInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests inspect the host's private lifecycle bookkeeping.
  return host as unknown as HostInternals
}

function runtimeFor(
  client: BotsDbWorkerClient,
  botIds: string[],
  options: {
    onBotsWritten?: (callback: () => void) => () => void
    notify?: () => void
  } = {}
): OrcaRuntimeService {
  const runtime = {
    botsDb: client,
    bots: {
      enabled: () => true,
      list: () => botIds.map((id) => ({ id, agent: 'pi', paused: false }))
    },
    onBotsWritten: options.onBotsWritten ?? (() => () => {}),
    notifyBotsChanged: options.notify ?? (() => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests reach only the host's bots DB, list, subscription and notice.
  return runtime as unknown as OrcaRuntimeService
}

it('force-removes a deleted bot whose earlier disconnect failed', async () => {
  secretStore()
  const client = worker()
  const root = await tempRoot()
  const store = feishuStore(client, join(root, 'feishu-local.sqlite'))
  let written: (() => void) | undefined
  const botIds = ['bot-1']
  const host = new FeishuLocalHost(
    runtimeFor(client, botIds, {
      onBotsWritten: (callback) => {
        written = callback
        return () => {}
      }
    }),
    root,
    join(root, SCOPE)
  )
  await internals(host).opening
  const added = await store.add(SCOPE, 'bot-1', {
    appId: APP_ID,
    sealedSecret: 'sealed',
    dmAllowlist: []
  })
  const connection = {
    binding: added,
    clearReactions: vi.fn(async () => {
      throw new Error('reaction cleanup failed')
    }),
    stop: vi.fn(async () => {})
  }
  internals(host).active.set('bot-1', connection)
  internals(host).failedRemovals.add('bot-1')
  botIds.length = 0
  written!()

  await vi.waitFor(() => expect(internals(host).active.has('bot-1')).toBe(false))
  expect(internals(host).failedRemovals.has('bot-1')).toBe(false)
  expect(await store.bindings(SCOPE)).toEqual([])
  await host.stop()
})

it('refuses access-rule edits and pairing while a failed removal is pending', async () => {
  secretStore()
  const client = worker()
  const root = await tempRoot()
  const store = feishuStore(client, join(root, 'feishu-local.sqlite'))
  const host = new FeishuLocalHost(runtimeFor(client, ['bot-1']), root, join(root, SCOPE))
  await internals(host).opening
  const added = await store.add(SCOPE, 'bot-1', {
    appId: APP_ID,
    sealedSecret: 'sealed',
    dmAllowlist: ['ou_allowed']
  })
  internals(host).active.set('bot-1', {
    binding: added,
    startPairing: vi.fn(() => true),
    state: async () => ({ status: 'off' }),
    stop: vi.fn(async () => {})
  })
  internals(host).failedRemovals.add('bot-1')

  await expect(host.updateRules('bot-1', { dmAllowlist: [], group: null })).rejects.toThrow(
    'being removed'
  )
  expect((await store.bindings(SCOPE))[0].dmAllowlist).toEqual(['ou_allowed'])
  await expect(host.startPairing('bot-1')).rejects.toThrow('being removed')
  await host.stop()
})

it('tracks a QR-initiated connection so stop waits for it', async () => {
  let release!: (bytes: Buffer) => void
  const gate = new Promise<Buffer>((resolve) => {
    release = resolve
  })
  let encryptStarted!: () => void
  const started = new Promise<void>((resolve) => {
    encryptStarted = resolve
  })
  secretStore(async () => {
    encryptStarted()
    return gate
  })
  const client = worker()
  const root = await tempRoot()
  const store = feishuStore(client, join(root, 'feishu-local.sqlite'))
  const host = new FeishuLocalHost(runtimeFor(client, ['bot-1']), root, join(root, SCOPE))
  internals(host).qr.register = async (options: {
    onQRCodeReady: (info: { url: string; expireIn: number }) => void
  }) => {
    options.onQRCodeReady({ url: AUTH_URL, expireIn: 60 })
    return {
      client_id: APP_ID,
      client_secret: SECRET,
      user_info: { tenant_brand: 'feishu' }
    }
  }

  await expect(host.qrBegin('bot-1', {})).resolves.toMatchObject({ ok: true })
  await started
  let stopped = false
  const stopping = host.stop().then(() => {
    stopped = true
  })
  // stop() is waiting on the encryption gate; flush microtasks and prove it has not finished.
  await Promise.resolve()
  expect(stopped).toBe(false)
  release(Buffer.from('sealed'))
  await stopping
  expect(internals(host).active.size).toBe(0)
  expect(await store.bindings(SCOPE)).toEqual([])
})

it('stops a freshly launched connection when stop begins during startup', async () => {
  secretStore()
  const client = worker()
  const root = await tempRoot()
  const store = feishuStore(client, join(root, 'feishu-local.sqlite'))
  let host!: FeishuLocalHost
  let notifications = 0
  let stopping: Promise<void> | undefined
  const runtime = runtimeFor(client, ['bot-1'], {
    notify: () => {
      notifications += 1
      if (notifications === 1) {
        stopping = host.stop()
      }
    }
  })
  host = new FeishuLocalHost(runtime, root, join(root, SCOPE))
  await internals(host).opening

  await internals(host).connectBot(
    'bot-1',
    { appId: APP_ID, appSecret: SECRET },
    { awaitPairing: true }
  )

  await stopping
  expect(internals(host).active.size).toBe(0)
  expect(await store.bindings(SCOPE)).toEqual([])
  await host.stop()
})

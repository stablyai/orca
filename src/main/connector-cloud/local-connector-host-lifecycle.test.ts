import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bot-types'
import { larkAppKey } from '#shared/connector-bot-lark-contract'
import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { defaultLarkCredentialStorePath, LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkRestClient } from '../lark/lark-rest-client'
import { saveAndConnectLarkApp } from '../lark/lark-setup-service'
import { installLocalConnectorHost } from './local-connector-host-lifecycle'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LARK_APP_ID = 'cli_a1b2c3d4e5f60001'

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

function makeBot(patch: Partial<Bot> = {}): Bot {
  return BotSchema.parse({
    id: 'bot-maya',
    name: "Maya's agent",
    hostId: 'local',
    folder: 'maya',
    folderWorkspaceId: 'ws-maya',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch
  })
}

describe('local connector host lifecycle & recovery edge cases', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
      decryptString: (ciphertext) => {
        if (!ciphertext.subarray(0, 4).equals(Buffer.from('ENC:'))) {
          throw new Error('bad ciphertext')
        }
        return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
      }
    })
  })

  afterEach(() => {
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  it('never publishes a candidate stopped by switch off/on while start() is pending', async () => {
    const dir = makeTempDir('local-connectors-cancel-race-')
    let enabled = true
    const watch: { fn: ((on: boolean) => void) | null } = { fn: null }
    let releaseFirstStart!: () => void
    const firstStartGate = new Promise<void>((resolve) => {
      releaseFirstStart = resolve
    })
    let firstStartEntered!: () => void
    const firstStartRunning = new Promise<void>((resolve) => {
      firstStartEntered = resolve
    })

    const candidates: {
      id: number
      stop: ReturnType<typeof vi.fn>
      start: ReturnType<typeof vi.fn>
    }[] = []
    const published: number[] = []
    const installed = installLocalConnectorHost({
      tag: 'test',
      isEnabled: () => enabled,
      hasConfiguredRecords: () => true,
      credentialFilePath: () => join(dir, 'apps.enc'),
      createService: async () => {
        const id = candidates.length + 1
        const svc = {
          id,
          stop: vi.fn(),
          start: vi.fn(async () => {
            if (id === 1) {
              firstStartEntered()
              await firstStartGate
            }
          })
        }
        candidates.push(svc)
        return svc
      },
      onInstance: (svc) => {
        if (svc) {
          published.push(svc.id)
        }
      },
      watchEnabled: (fn) => {
        watch.fn = fn
        return () => {
          watch.fn = null
        }
      }
    })

    try {
      await firstStartRunning
      // Toggle OFF then back ON while candidate 1's start() is still pending.
      enabled = false
      watch.fn?.(false)
      expect(candidates[0]!.stop).toHaveBeenCalledTimes(1)

      enabled = true
      watch.fn?.(true)

      // Now let candidate 1's start() finish; it must never be published.
      releaseFirstStart()
      const res = await installed.ensureStarted()
      expect(res.status).toBe('ready')
      if (res.status === 'ready') {
        expect(res.host.id).toBe(2)
      }
      expect(published).toEqual([2])
    } finally {
      installed.stop()
    }
  })

  it('saves this request credential when concurrent Lark recovery already booted the host for the same App ID', async () => {
    const dir = makeTempDir('lark-concurrent-recovery-')
    const credPath = defaultLarkCredentialStorePath(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_new_secret_2',
      botOpenId: 'ou_bot_maya',
      botName: "Maya's agent",
      activateStatus: 2,
      groupMsgMissing: false
    })
    await server.start()

    let bots: Bot[] = [makeBot()]
    const store = new LarkCredentialStore(credPath)
    await store.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_old_secret_1',
      region: 'feishu',
      botId: 'bot-maya',
      ownerOpenId: 'ou_owner_old'
    })
    const existingHost = new LarkHostService({
      userDataPath: dir,
      credentialStore: store,
      domainOverride: server.baseUrl,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    await existingHost.start()

    try {
      const res = await saveAndConnectLarkApp(
        null,
        async (id, updater) => {
          bots = bots.map((entry) => (entry.id === id ? { ...entry, ...updater(entry) } : entry))
        },
        {
          botId: 'bot-maya',
          region: 'feishu',
          appId: LARK_APP_ID,
          appSecret: 'sec_new_secret_2',
          ownerOpenId: 'ou_owner_maya'
        },
        {
          domainOverride: server.baseUrl,
          // Simulates recoverWith returning an already-ready host booted by a racing recovery call.
          overwriteAndStart: async () => existingHost
        }
      )
      expect(res.status).toBe('connected')
      expect(await store.getApp(LARK_APP_ID)).toMatchObject({
        appSecret: 'sec_new_secret_2',
        ownerOpenId: 'ou_owner_maya'
      })
    } finally {
      existingHost.stop()
      await server.close()
    }
  })

  it('connects the saved Lark apps that did not open at start once another app is connected', async () => {
    let isUnlocked = false
    const isEncryptionAvailable = () => isUnlocked
    setSecretStore({ ...getSecretStore(), isEncryptionAvailable })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active'
    })
    const dir = makeTempDir('lark-unlocked-later-')
    const store = new LarkCredentialStore(defaultLarkCredentialStorePath(dir))
    const app = (n: number) => ({
      appId: larkAppKey(`cli_a1b2c3d4e5f6000${n}`, 'open.feishu.example.com'),
      appSecret: `sec_${n}`,
      region: 'feishu' as const,
      botId: `bot-${n}`,
      ownerOpenId: 'ou_owner_maya'
    })
    isUnlocked = true
    await store.saveApp(app(1))
    isUnlocked = false
    let bots = [1, 2].map((n) =>
      makeBot({
        id: `bot-${n}`,
        larkApps: n === 1 ? [{ appId: app(1).appId, region: 'feishu' }] : []
      })
    )
    const host = new LarkHostService({
      userDataPath: dir,
      credentialStore: store,
      getBots: () => bots,
      seam: () => null,
      host: () => ({})
    })
    const connected: string[] = []
    vi.spyOn(host.wsManager, 'connectApp').mockImplementation(async ({ appId }) => {
      connected.push(appId)
      return true
    })
    try {
      await host.start()
      expect(connected).toEqual([])
      isUnlocked = true
      await saveAndConnectLarkApp(
        host,
        async (id, updater) => {
          bots = bots.map((entry) => (entry.id === id ? { ...entry, ...updater(entry) } : entry))
        },
        app(2)
      )
      expect(connected.toSorted()).toEqual([app(1).appId, app(2).appId])
    } finally {
      host.stop()
    }
  })

  it('never connects a saved Lark app again that is disconnected meanwhile', async () => {
    const dir = makeTempDir('lark-sync-fence-')
    const store = new LarkCredentialStore(defaultLarkCredentialStorePath(dir))
    const app = (n: number) => ({
      appId: `cli_a1b2c3d4e5f6000${n}`,
      appSecret: `sec_${n}`,
      region: 'feishu' as const,
      botId: `bot-${n}`,
      ownerOpenId: 'ou_owner_maya'
    })
    const host = new LarkHostService({
      userDataPath: dir,
      credentialStore: store,
      getBots: () => [1, 2].map((n) => makeBot({ id: `bot-${n}` })),
      seam: () => null,
      host: () => ({})
    })
    const remove = (n: number) => host.disconnectApp(app(n).appId, { deleteCredentials: true })
    let whileConnecting: (() => Promise<void>) | undefined
    const connected: string[] = []
    vi.spyOn(host.wsManager, 'connectApp').mockImplementation(async ({ appId }) => {
      connected.push(appId)
      await whileConnecting?.()
      return false
    })
    try {
      await host.start()
      await store.saveApp(app(1))
      // The list is read before the login is deleted.
      const listed = store.getApp(app(1).appId)
      const sync = host.syncSavedApps()
      await listed
      await Promise.all([sync, remove(1)])
      expect(host.getRestClient(app(1).appId)).toBeNull()

      // The whole disconnect runs while another app of the list connects.
      await store.saveApp(app(1))
      await store.saveApp(app(2))
      connected.length = 0
      whileConnecting = () => remove(2)
      await host.syncSavedApps()
      expect(connected).toEqual([app(1).appId])
      expect(host.getRestClient(app(2).appId)).toBeNull()
    } finally {
      host.stop()
    }
  })

  it('leaves a saved Lark app alone while its bot is being moved, without ending the move', async () => {
    const dir = makeTempDir('lark-sync-moving-')
    const store = new LarkCredentialStore(defaultLarkCredentialStorePath(dir))
    const turnsAway = vi.fn(() => true)
    const host = new LarkHostService({
      userDataPath: dir,
      credentialStore: store,
      getBots: () => [makeBot()],
      isMoving: (botId) => botId === 'bot-maya',
      turnsAway,
      seam: () => null,
      host: () => ({})
    })
    const connect = vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(false)
    try {
      await host.start()
      await store.saveApp({
        appId: LARK_APP_ID,
        appSecret: 'sec_moving',
        region: 'feishu',
        botId: 'bot-maya',
        ownerOpenId: 'ou_owner_maya'
      })
      await host.syncSavedApps()
      expect(connect).not.toHaveBeenCalled()
      expect(turnsAway).not.toHaveBeenCalled()
    } finally {
      host.stop()
    }
  })
})

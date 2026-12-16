import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { defaultLarkCredentialStorePath, LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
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

  it('rechecks cancellation after the post-failure stat instead of returning a stale failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = makeTempDir('local-connectors-post-stat-cancel-')
    const credPath = join(dir, 'apps.enc')
    writeFileSync(credPath, Buffer.from([0x00, 0x01, 0x02]))

    let enabled = false
    const watch: { fn: ((on: boolean) => void) | null } = { fn: null }
    let pathReads = 0
    let candidateCount = 0

    const installed = installLocalConnectorHost({
      tag: 'test',
      isEnabled: () => enabled,
      hasConfiguredRecords: () => true,
      credentialFilePath: () => {
        pathReads += 1
        // 1st read: ensureStarted(); 2nd read: activate() pre-attempt stat;
        // 3rd read: catch block post-failure stat -> toggle switch off/on while stat is pending.
        if (pathReads === 3) {
          enabled = false
          watch.fn?.(false)
          enabled = true
          watch.fn?.(true)
        }
        return credPath
      },
      createService: async () => {
        const id = ++candidateCount
        return {
          id,
          stop: vi.fn(),
          start: vi.fn(async () => {
            if (id === 1) {
              throw new CredentialDecryptionError('Lark')
            }
          })
        }
      },
      onInstance: () => undefined,
      watchEnabled: (fn) => {
        watch.fn = fn
        return () => {
          watch.fn = null
        }
      }
    })

    try {
      enabled = true
      const res = await installed.ensureStarted()
      expect(res.status).toBe('ready')
      if (res.status === 'ready') {
        expect(res.host.id).toBe(2)
      }
    } finally {
      installed.stop()
    }
  })

  it('does not cache host_start_failed when switch-off cancels a failing credential inspection', async () => {
    const dir = makeTempDir('local-connectors-inspect-cancel-')
    const credPath = join(dir, 'apps.enc')
    const invalidPath = join(dir, 'invalid\0apps.enc')
    writeFileSync(credPath, Buffer.from([0x00, 0x01, 0x02]))

    let enabled = false
    let pathBroken = true
    const watch: { fn: ((on: boolean) => void) | null } = { fn: null }
    let candidateCount = 0

    const installed = installLocalConnectorHost({
      tag: 'test',
      isEnabled: () => enabled,
      hasConfiguredRecords: () => true,
      credentialFilePath: () => (pathBroken ? invalidPath : credPath),
      createService: async () => ({
        id: ++candidateCount,
        stop: vi.fn(),
        start: vi.fn(async () => undefined)
      }),
      onInstance: () => undefined,
      watchEnabled: (fn) => {
        watch.fn = fn
        return () => {
          watch.fn = null
        }
      }
    })

    try {
      // 1. Switch turns off while ensureStarted() awaits a failing stat.
      enabled = true
      const whileTurningOff = installed.ensureStarted({ ifConfigured: true })
      enabled = false
      watch.fn?.(false)
      expect(await whileTurningOff).toEqual({ status: 'off' })

      // Switching back on after fixing the path must start cleanly, not return a stale failure.
      pathBroken = false
      enabled = true
      watch.fn?.(true)
      const afterReenable = await installed.ensureStarted({ ifConfigured: true })
      expect(afterReenable.status).toBe('ready')
      expect(candidateCount).toBe(1)

      // 2. Switch toggles off and immediately back on while a failing stat is pending.
      enabled = false
      watch.fn?.(false)
      pathBroken = true
      enabled = true
      const whileToggling = installed.ensureStarted({ ifConfigured: true })
      pathBroken = false
      enabled = false
      watch.fn?.(false)
      enabled = true
      watch.fn?.(true)
      const afterToggle = await whileToggling
      expect(afterToggle.status).toBe('ready')
      expect(candidateCount).toBe(2)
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
})

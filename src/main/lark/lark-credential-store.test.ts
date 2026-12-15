import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { recheckLarkApproval } from './lark-approval-recheck'
import { defaultLarkCredentialStorePath, LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { completeLarkOwnerPairing } from './lark-identity-lookup'
import { saveAndConnectLarkApp } from './lark-setup-service'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

/** The persisted shape of the build before mention-only: four statuses, no groupMode. */
const releasedAppsFileSchema = z.object({
  version: z.literal(1),
  apps: z.record(
    z.string().min(1),
    z.object({
      appId: z.string().min(1),
      appSecret: z.string().min(1),
      region: z.enum(['feishu', 'lark']),
      botId: z.string().min(1),
      ownerOpenId: z.string().min(1).optional(),
      ownerName: z.string().optional(),
      tenantName: z.string().optional(),
      botOpenId: z.string().min(1).optional(),
      botName: z.string().optional(),
      groupMsgStatus: z.enum(['active', 'pending_admin', 'missing', 'unknown']).optional(),
      installationId: z.string().min(1).optional(),
      updatedAt: z.string().min(1)
    })
  )
})

type StoredApps = { apps: Record<string, Record<string, unknown>> }

/** Decrypts the file with the fake secret store set up above ("ENC:" + XOR 0x5a). */
function decodeStoredApps(filePath: string): StoredApps {
  const raw = readFileSync(filePath)
  return JSON.parse(xorBuffer(raw.subarray(4)).toString('utf-8'))
}

describe('LarkCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let previousAppEnv: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousAppEnv = Object.getOwnPropertyDescriptor(globalThis, APP_ENV_SLOT)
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
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    Object.defineProperty(
      globalThis,
      APP_ENV_SLOT,
      previousAppEnv ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStore(): { store: LarkCredentialStore; filePath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'lark-cred-store-'))
    dirs.push(dir)
    const filePath = join(dir, 'lark', 'apps.enc')
    return { store: new LarkCredentialStore(filePath), filePath }
  }

  it('encrypts credentials on disk and round-trips per-app reads and updates', async () => {
    const { store, filePath } = makeStore()

    await store.saveApp({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_top_secret_value_1',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_testowner000001',
      ownerName: 'Ada',
      tenantName: 'Acme CN',
      botOpenId: 'ou_testbot00000001',
      botName: 'Scout',
      groupMsgStatus: 'active'
    })

    const rawOnDisk = readFileSync(filePath)
    expect(rawOnDisk.toString('utf-8')).not.toContain('sec_top_secret_value_1')
    expect(rawOnDisk.subarray(0, 4).toString('utf-8')).toBe('ENC:')

    const loaded = await store.getApp('cli_testapp00000001')
    expect(loaded).toMatchObject({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_top_secret_value_1',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_testowner000001',
      botOpenId: 'ou_testbot00000001',
      groupMsgStatus: 'active'
    })

    const updated = await store.updateApp('cli_testapp00000001', {
      groupMsgStatus: 'pending_admin',
      tenantName: 'Acme CN HQ'
    })
    expect(updated?.groupMsgStatus).toBe('pending_admin')
    expect(updated?.tenantName).toBe('Acme CN HQ')
    expect(updated?.appSecret).toBe('sec_top_secret_value_1')

    const pendingEnable = await store.updateApp('cli_testapp00000001', {
      groupMsgStatus: 'pending_admin',
      appEnabled: false
    })
    expect(pendingEnable?.groupMsgStatus).toBe('pending_admin')
    expect(pendingEnable?.appEnabled).toBe(false)
    expect(await store.getApp('cli_testapp00000001')).toMatchObject({
      groupMsgStatus: 'pending_admin',
      appEnabled: false
    })

    // Downgrade safety: v1.4.310's exact schema (strict enum, no appEnabled key) must parse the stored payload.
    const v14310CredentialSchema = z.object({
      appId: z.string().min(1),
      appSecret: z.string().min(1),
      region: z.enum(['feishu', 'lark']),
      botId: z.string().min(1),
      ownerOpenId: z.string().min(1).optional(),
      ownerName: z.string().optional(),
      tenantName: z.string().optional(),
      botOpenId: z.string().min(1).optional(),
      botName: z.string().optional(),
      groupMsgStatus: z.enum(['active', 'pending_admin', 'missing', 'unknown']).optional(),
      installationId: z.string().min(1).optional(),
      updatedAt: z.string().min(1)
    })
    const v14310FileSchema = z.object({
      version: z.literal(1),
      apps: z.record(z.string().min(1), v14310CredentialSchema)
    })
    const storedJson: unknown = JSON.parse(
      xorBuffer(readFileSync(filePath).subarray(4)).toString('utf-8')
    )
    const parsedByOld = v14310FileSchema.safeParse(storedJson)
    expect(parsedByOld.success).toBe(true)
    if (parsedByOld.success) {
      expect(parsedByOld.data.apps['cli_testapp00000001']?.groupMsgStatus).toBe('pending_admin')
    }
  })

  it('stores mention-only without a status so builds that predate the mode still parse the file', async () => {
    const { store, filePath } = makeStore()
    await store.saveApp({
      appId: 'cli_mention_only_01',
      appSecret: 'sec_mention',
      region: 'feishu',
      botId: 'bot-scout',
      botOpenId: 'ou_bot_scout',
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested',
      appEnabled: false
    })
    await store.saveApp({
      appId: 'cli_group_read_01',
      appSecret: 'sec_group',
      region: 'lark',
      botId: 'bot-scout',
      groupMode: 'all_group_messages',
      groupMsgStatus: 'pending_admin'
    })

    const stored = decodeStoredApps(filePath)
    expect(releasedAppsFileSchema.safeParse(stored).success).toBe(true)
    expect(stored.apps['cli_mention_only_01']).not.toHaveProperty('groupMsgStatus')
    expect(stored.apps['cli_group_read_01']?.['groupMsgStatus']).toBe('pending_admin')

    // Runtime keeps the mode-specific status for both apps.
    expect(await store.getApp('cli_mention_only_01')).toMatchObject({
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested',
      appEnabled: false
    })
    expect(await store.getApp('cli_group_read_01')).toMatchObject({
      groupMode: 'all_group_messages',
      groupMsgStatus: 'pending_admin'
    })

    // An unrelated update round-trips the derived status instead of persisting it.
    const updated = await store.updateApp('cli_mention_only_01', { tenantName: 'Acme CN' })
    expect(updated).toMatchObject({ groupMsgStatus: 'not_requested', tenantName: 'Acme CN' })
    expect(decodeStoredApps(filePath).apps['cli_mention_only_01']).not.toHaveProperty(
      'groupMsgStatus'
    )
  })

  it('keeps overwrite recovery readable by the released build and documents what a downgrade loses', async () => {
    const { store, filePath } = makeStore()
    await store.overwriteWithApp({
      appId: 'cli_recovered_01',
      appSecret: 'sec_recovered',
      region: 'feishu',
      botId: 'bot-scout',
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested'
    })

    const stored = decodeStoredApps(filePath)
    expect(releasedAppsFileSchema.safeParse(stored).success).toBe(true)
    expect(stored.apps['cli_recovered_01']).not.toHaveProperty('groupMsgStatus')
    expect(await store.getApp('cli_recovered_01')).toMatchObject({
      groupMode: 'mention_only',
      groupMsgStatus: 'not_requested'
    })

    // The released build knows neither field, so writing its parse back drops the mode to group read.
    const asReleasedBuildReadsIt = releasedAppsFileSchema.parse(stored)
    expect(asReleasedBuildReadsIt.apps['cli_recovered_01']).not.toHaveProperty('groupMode')
  })

  it('deletes all apps for a removed bot while keeping other bots intact and unlinks when empty', async () => {
    const { store, filePath } = makeStore()

    await store.saveApp({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_one',
      region: 'lark',
      botId: 'bot-scout'
    })
    await store.saveApp({
      appId: 'cli_testapp00000002',
      appSecret: 'sec_two',
      region: 'feishu',
      botId: 'bot-pip'
    })

    const removed = await store.deleteAppsForBot('bot-scout')
    expect(removed).toEqual(['cli_testapp00000001'])
    expect(await store.getApp('cli_testapp00000001')).toBeNull()
    expect((await store.getAppsForBot('bot-pip')).map((entry) => entry.appId)).toEqual([
      'cli_testapp00000002'
    ])

    expect(await store.deleteApp('cli_testapp00000002')).toBe(true)
    expect(await store.deleteApp('cli_testapp00000002')).toBe(false)
    expect(await store.listApps()).toEqual([])
    expect(() => statSync(filePath)).toThrow()
  })

  it('falls back to owner-only plaintext when OS keyring encryption is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      }
    })
    try {
      const { store, filePath } = makeStore()
      await store.saveApp({
        appId: 'cli_testapp00000003',
        appSecret: 'sec_headless',
        region: 'lark',
        botId: 'bot-headless'
      })
      if (process.platform !== 'win32') {
        expect(statSync(filePath).mode & 0o777).toBe(0o600)
      }
      expect((await store.getApp('cli_testapp00000003'))?.appSecret).toBe('sec_headless')
    } finally {
      warn.mockRestore()
    }
  })

  it('throws CredentialDecryptionError on undecryptable ciphertext', async () => {
    const { store, filePath } = makeStore()
    await store.saveApp({
      appId: 'cli_testapp00000004',
      appSecret: 'sec_four',
      region: 'lark',
      botId: 'bot-four'
    })
    writeFileSync(filePath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]))

    await expect(store.listApps()).rejects.toBeInstanceOf(CredentialDecryptionError)
  })

  it('keeps standard-profile Lark credential path under ~/.orca/lark and state under <userData>', () => {
    const fakeAppData = join(tmpdir(), 'orca-app-data-standard-lark')
    setAppEnvironment({
      getPath: (name) => (name === 'appData' ? fakeAppData : join(fakeAppData, 'Orca')),
      getAppPath: () => fakeAppData,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })

    for (const userDataPath of [
      join(fakeAppData, 'Orca'),
      join(fakeAppData, 'orca-dev'),
      join(homedir(), '.orca')
    ]) {
      expect(defaultLarkCredentialStorePath(userDataPath)).toBe(
        join(homedir(), '.orca', 'lark', 'apps.enc')
      )
      const service = new LarkHostService({
        userDataPath,
        getBots: () => [],
        seam: () => null,
        host: () => ({}),
        isEnabled: () => false
      })
      expect(service.credentialStore.path).toBe(join(homedir(), '.orca', 'lark', 'apps.enc'))
      expect(service.stateStore.path).toBe(join(userDataPath, 'lark-state.json'))
      service.stop()
    }
  })

  it('isolates non-standard profile Lark credentials and state under <userData>', async () => {
    const isolatedDir = mkdtempSync(join(tmpdir(), 'lark-isolated-profile-'))
    dirs.push(isolatedDir)

    const service = new LarkHostService({
      userDataPath: isolatedDir,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      expect(service.credentialStore.path).toBe(join(isolatedDir, 'lark', 'apps.enc'))
      expect(service.stateStore.path).toBe(join(isolatedDir, 'lark-state.json'))

      await service.credentialStore.saveApp({
        appId: 'cli_isolatedapp00001',
        appSecret: 'sec_isolated_value',
        region: 'lark',
        botId: 'bot-isolated'
      })
      await service.stateStore.load()
      service.stateStore.markMessageSeen('cli_isolatedapp00001', 'om_msg_1', 1_000)
      await service.stateStore.flush()

      expect(existsSync(join(isolatedDir, 'lark', 'apps.enc'))).toBe(true)
      expect(existsSync(join(isolatedDir, 'lark-state.json'))).toBe(true)
    } finally {
      service.stop()
    }
  })

  it('rejects a stale owner pairing when the app was deleted and replaced with the same appId during probe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-stale-pair-'))
    dirs.push(dir)
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      const original = await service.credentialStore.saveApp({
        appId: 'cli_shared_app_0001',
        appSecret: 'sec_original',
        region: 'lark',
        botId: 'bot-original'
      })
      const sendMessage = vi.fn().mockResolvedValue({ messageId: 'om_confirm' })
      const onOwnerPaired = vi.fn().mockResolvedValue(undefined)
      let releaseProbe!: () => void
      const probeGate = new Promise<void>((resolve) => {
        releaseProbe = resolve
      })

      const pairingPromise = completeLarkOwnerPairing(
        {
          getRestClient: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal LarkRestClient stub for pairing race test.
            ({
              probeAccess: async () => {
                await probeGate
                return { status: 'connected', groupMsgStatus: 'active', botName: 'Scout' }
              },
              sendMessage
            }) as unknown as ReturnType<LarkHostService['getRestClient']>,
          updateAppMetadata: (appId, patch, expected) =>
            service.updateAppMetadata(appId, patch, expected)
        },
        original,
        'ou_stale_owner',
        'oc_chat_stale',
        onOwnerPaired
      )

      // Delete and replace the same appId for another agent while probeAccess is in flight.
      await service.disconnectApp('cli_shared_app_0001', { deleteCredentials: true })
      const replacement = await service.credentialStore.saveApp({
        appId: 'cli_shared_app_0001',
        appSecret: 'sec_replacement',
        region: 'lark',
        botId: 'bot-replacement'
      })
      releaseProbe()
      await pairingPromise

      const stored = await service.credentialStore.getApp('cli_shared_app_0001')
      expect(stored?.botId).toBe('bot-replacement')
      expect(stored?.installationId).toBe(replacement.installationId)
      expect(stored?.ownerOpenId).toBeUndefined()
      expect(onOwnerPaired).not.toHaveBeenCalled()
      expect(sendMessage).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('preserves stored tenantName and matching ownerName on manual reconnect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-reconnect-names-'))
    dirs.push(dir)
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.end(JSON.stringify({ code: 0, tenant_access_token: 't-tok', expire: 7200 }))
        return
      }
      if (req.url === '/open-apis/bot/v3/info') {
        res.end(
          JSON.stringify({
            code: 0,
            bot: { open_id: 'ou_bot_1', app_name: 'Scout', activate_status: 2 }
          })
        )
        return
      }
      res.end(JSON.stringify({ code: 0, data: {} }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const service = new LarkHostService({
      userDataPath: dir,
      domainOverride: `http://127.0.0.1:${port}`,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      await service.credentialStore.saveApp({
        appId: 'cli_reconnect_0001',
        appSecret: 'sec_old',
        region: 'lark',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner_ada',
        ownerName: 'Ada Lovelace',
        tenantName: 'Northstar Labs'
      })
      const updateBotRecord = vi.fn().mockResolvedValue(undefined)
      const res = await saveAndConnectLarkApp(service, updateBotRecord, {
        botId: 'bot-scout',
        appId: 'cli_reconnect_0001',
        appSecret: 'sec_rotated',
        region: 'lark'
      })
      expect(res.status).toBe('connected')
      const stored = await service.credentialStore.getApp('cli_reconnect_0001')
      expect(stored?.tenantName).toBe('Northstar Labs')
      expect(stored?.ownerOpenId).toBe('ou_owner_ada')
      expect(stored?.ownerName).toBe('Ada Lovelace')

      // Changing ownerOpenId on reconnect drops the stale ownerName while keeping tenantName.
      await saveAndConnectLarkApp(service, updateBotRecord, {
        botId: 'bot-scout',
        appId: 'cli_reconnect_0001',
        appSecret: 'sec_rotated_2',
        region: 'lark',
        ownerOpenId: 'ou_owner_other'
      })
      const storedChangedOwner = await service.credentialStore.getApp('cli_reconnect_0001')
      expect(storedChangedOwner?.tenantName).toBe('Northstar Labs')
      expect(storedChangedOwner?.ownerOpenId).toBe('ou_owner_other')
      expect(storedChangedOwner?.ownerName).toBeUndefined()
    } finally {
      service.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('re-probes legacy pending_admin apps on host start without blocking startup and rate-limits repeat checks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-startup-reprobe-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    const appId = 'cli_a1b2c3d4e5f60099'
    server.registerApp({
      appId,
      appSecret: 'sec_legacy_1',
      botOpenId: 'ou_bot_legacy',
      botName: 'Scout',
      activateStatus: 1,
      groupMsgMissing: true
    })
    await server.start()

    let now = 1_700_000_000_000
    let stateChanges = 0
    const bot: Bot = {
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-scout',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: null,
      createdAt: 0,
      updatedAt: 0
    }
    const service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => true,
      now: () => now,
      onStateChanged: () => {
        stateChanges += 1
      }
    })
    try {
      // Simulate a v1.4.310 record: groupMsgStatus is 'pending_admin' and appEnabled is absent.
      await service.credentialStore.saveApp({
        appId,
        appSecret: 'sec_legacy_1',
        region: 'lark',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner_maya',
        groupMsgStatus: 'pending_admin'
      })

      await service.start()
      await vi.waitFor(async () => {
        expect((await service.credentialStore.getApp(appId))?.appEnabled).toBe(false)
      })
      expect((await service.credentialStore.getApp(appId))?.groupMsgStatus).toBe('pending_admin')
      expect(stateChanges).toBeGreaterThan(0)

      // Within the 10-minute throttle, syncSavedApps does not re-probe even if the server flips.
      server.registerApp({
        appId,
        appSecret: 'sec_legacy_1',
        botOpenId: 'ou_bot_legacy',
        botName: 'Scout',
        activateStatus: 2,
        groupMsgMissing: true,
        chats: [{ chatId: 'oc_group_1', name: 'Ops', members: [] }]
      })
      await service.syncSavedApps()
      expect((await service.credentialStore.getApp(appId))?.appEnabled).toBe(false)

      // Once the throttle elapses, re-probing picks up appEnabled: true while keeping pending_admin.
      now += 11 * 60_000
      await service.syncSavedApps()
      await vi.waitFor(async () => {
        expect((await service.credentialStore.getApp(appId))?.appEnabled).toBe(true)
      })
      expect((await service.credentialStore.getApp(appId))?.groupMsgStatus).toBe('pending_admin')
    } finally {
      service.stop()
      await server.close()
    }
  })

  it('drops a stale recheckLarkApproval write when a newer check already updated the app', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-stale-recheck-'))
    dirs.push(dir)
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      const appId = 'cli_a1b2c3d4e5f60088'
      const legacy = await service.credentialStore.saveApp({
        appId,
        appSecret: 'sec_stale_1',
        region: 'lark',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner_maya',
        groupMsgStatus: 'pending_admin'
      })
      let releaseProbe!: () => void
      const probeGate = new Promise<void>((resolve) => {
        releaseProbe = resolve
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal LarkRestClient stub for stale recheck test.
      const stubClient = {
        probeAccess: async () => {
          await probeGate
          return {
            status: 'pending_enable' as const,
            groupMsgStatus: 'pending_admin' as const,
            appEnabled: false
          }
        }
      } as unknown as ReturnType<LarkHostService['getRestClient']>

      const recheckPromise = recheckLarkApproval(
        {
          getRestClient: () => stubClient,
          updateAppMetadata: (id, patch, expected) => service.updateAppMetadata(id, patch, expected)
        },
        legacy,
        { lastCheckedAt: new Map(), now: 1_700_000_000_000 }
      )

      // A newer Check again already confirmed the app is enabled while the startup probe was in flight.
      await service.updateAppMetadata(appId, { groupMsgStatus: 'pending_admin', appEnabled: true })
      releaseProbe()
      await recheckPromise

      expect(await service.credentialStore.getApp(appId)).toMatchObject({
        groupMsgStatus: 'pending_admin',
        appEnabled: true
      })
    } finally {
      service.stop()
    }
  })

  it('keeps saved pending status when recheckLarkApproval gets an inconclusive unknown probe, and applies confirmed results', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-unknown-recheck-'))
    dirs.push(dir)
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => [],
      seam: () => null,
      host: () => ({}),
      isEnabled: () => false
    })
    try {
      const appId = 'cli_a1b2c3d4e5f60077'
      const saved = await service.credentialStore.saveApp({
        appId,
        appSecret: 'sec_unknown_1',
        region: 'lark',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner_maya',
        groupMsgStatus: 'pending_admin',
        appEnabled: false
      })
      let probeResult: {
        status: 'connected'
        groupMsgStatus: 'unknown' | 'active'
        appEnabled: boolean
      } = {
        status: 'connected',
        groupMsgStatus: 'unknown',
        appEnabled: true
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal LarkRestClient stub for inconclusive probe test.
      const stubClient = {
        probeAccess: async () => probeResult
      } as unknown as ReturnType<LarkHostService['getRestClient']>
      const hostStub = {
        getRestClient: () => stubClient,
        updateAppMetadata: (
          id: string,
          patch: Parameters<LarkHostService['updateAppMetadata']>[1],
          expected?: Parameters<LarkHostService['updateAppMetadata']>[2]
        ) => service.updateAppMetadata(id, patch, expected)
      }

      await recheckLarkApproval(hostStub, saved, {
        lastCheckedAt: new Map(),
        now: 1_700_000_000_000
      })
      expect(await service.credentialStore.getApp(appId)).toMatchObject({
        groupMsgStatus: 'pending_admin',
        appEnabled: false
      })

      // Confirmed result still applies once the probe succeeds.
      probeResult = { status: 'connected', groupMsgStatus: 'active', appEnabled: true }
      await recheckLarkApproval(hostStub, saved, {
        lastCheckedAt: new Map(),
        now: 1_700_000_000_000
      })
      expect(await service.credentialStore.getApp(appId)).toMatchObject({
        groupMsgStatus: 'active',
        appEnabled: true
      })
    } finally {
      service.stop()
    }
  })
})

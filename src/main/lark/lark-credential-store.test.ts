import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { savedLarkServerAddress } from './lark-app-files'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { completeLarkOwnerPairing } from './lark-identity-lookup'
import { recordLarkSendOutcome } from './lark-send-permission'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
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

  describe("apps of a company's own server", () => {
    const PUBLIC = {
      appId: 'cli_testapp00000006',
      appSecret: 'sec_public',
      region: 'feishu' as const,
      botId: 'bot-six'
    }
    const OWN = {
      ...PUBLIC,
      appId: 'cli_testapp00000007',
      appSecret: 'sec_own',
      serverAddress: 'open.feishu.example.com'
    }
    const secretsIn = (path: string): string =>
      xorBuffer(readFileSync(path).subarray(4)).toString('utf-8')

    // An older Orca drops the address it doesn't know and would send the secret to feishu.cn.
    it('are never in the file that an older Orca reads', async () => {
      const { store, filePath } = makeStore()
      await store.saveApp(PUBLIC)
      await store.saveApp(OWN)
      await store.updateApp(OWN.appId, { botName: 'Scout' })
      expect(secretsIn(filePath)).toContain('sec_public')
      expect(secretsIn(filePath)).not.toContain(OWN.appId)
      expect(await new LarkCredentialStore(filePath).listApps()).toMatchObject([PUBLIC, OWN])

      await store.saveApp({ ...PUBLIC, serverAddress: OWN.serverAddress })
      expect(existsSync(filePath)).toBe(false)
      expect(await store.deleteAppsForBot('bot-six')).toHaveLength(2)
      expect(await savedLarkServerAddress(filePath, OWN.appId)).toBeUndefined()
    })

    it('keep their address, and the other apps their logins, while theirs cannot be read', async () => {
      const { store, filePath } = makeStore()
      await store.saveApp(PUBLIC)
      await store.saveApp(OWN)
      const ownPath = join(dirname(filePath), 'apps-own-server.enc')
      writeFileSync(ownPath, Buffer.from([0x00, 0x01]))
      await expect(store.listApps()).rejects.toBeInstanceOf(CredentialDecryptionError)
      expect(await savedLarkServerAddress(filePath, OWN.appId)).toBe(OWN.serverAddress)
      expect(await savedLarkServerAddress(filePath, PUBLIC.appId)).toBeUndefined()

      await store.overwriteWithApp({ ...OWN, appSecret: 'sec_new' })
      expect(await store.listApps()).toMatchObject([PUBLIC, { ...OWN, appSecret: 'sec_new' }])

      writeFileSync(ownPath, Buffer.from([0x00, 0x01]))
      rmSync(join(dirname(filePath), 'apps-own-server.json'))
      await expect(savedLarkServerAddress(filePath, OWN.appId)).rejects.toBeInstanceOf(
        CredentialDecryptionError
      )
    })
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

  it('swallows store read rejections in recordLarkSendOutcome without leaving an unhandled rejection', async () => {
    const { store, filePath } = makeStore()
    const saved = await store.saveApp({
      appId: 'cli_testapp00000005',
      appSecret: 'sec_five',
      region: 'lark',
      botId: 'bot-five'
    })
    writeFileSync(filePath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]))

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      let settled!: () => void
      const done = new Promise<void>((resolve) => {
        settled = resolve
      })
      recordLarkSendOutcome(
        (appId, patch, expected) =>
          store.updateApp(appId, patch, expected).finally(() => {
            settled()
          }),
        saved,
        'missing_permission'
      )
      await done
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
      expect(saved.canSendReplies).toBeUndefined()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

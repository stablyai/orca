import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import type { Bot } from '#shared/bot-types'
import { larkAppKey } from '#shared/connector-bot-lark-contract'
import { getSecretStore, setSecretStore } from '#shared/secure-storage/secret-store'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { keepLarkApps } from './lark-app-move'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { completeLarkOwnerPairing } from './lark-identity-lookup'
import { recordLarkSendOutcome } from './lark-send-permission'

const beforeFs = vi.hoisted(() => ({ rename: () => {}, link: () => {}, unlink: () => {} }))
vi.mock('node:fs/promises', async (importActual) => {
  const real = await importActual<typeof fsPromises>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (from.endsWith('apps.enc')) {
        beforeFs.rename()
      }
      return real.rename(from, to)
    },
    link: async (from: string, to: string) => {
      beforeFs.link()
      return real.link(from, to)
    },
    unlink: async (path: string) => {
      beforeFs.unlink()
      return real.unlink(path)
    }
  }
})

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

function useKeyStore(key = 'v10:', isUnlocked = true): void {
  setSecretStore({
    isEncryptionAvailable: () => isUnlocked,
    describeProtectionGap: () => null,
    encryptString: (plaintext) =>
      Buffer.concat([Buffer.from(key), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
    decryptString: (ciphertext) => {
      if (!ciphertext.subarray(0, 4).equals(Buffer.from(key))) {
        throw new Error('bad ciphertext')
      }
      return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
    }
  })
}

describe('LarkCredentialStore', () => {
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let previousAppEnv: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousAppEnv = Object.getOwnPropertyDescriptor(globalThis, APP_ENV_SLOT)
    useKeyStore()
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
    beforeFs.rename = beforeFs.link = beforeFs.unlink = () => {}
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
    expect(rawOnDisk.subarray(0, 4).toString('utf-8')).toBe('v10:')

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

  it("keeps the apps of a company's own server out of the file that an older Orca reads", async () => {
    const { store, filePath } = makeStore()
    const shared = {
      appId: 'cli_testapp00000006',
      appSecret: 'sec_public',
      region: 'feishu' as const,
      botId: 'bot-six'
    }
    // The same App ID on another server is another app.
    const appId = larkAppKey(shared.appId, 'open.feishu.example.com:8443')
    const own = { ...shared, appId, appSecret: 'sec_own' }
    await store.saveApp(shared)
    await store.saveApp(own)
    await store.updateApp(appId, { botName: 'Scout' })
    const older = xorBuffer(readFileSync(filePath).subarray(4)).toString('utf-8')
    expect(older).toContain('sec_public')
    expect(older).not.toContain('sec_own')
    expect(await store.listApps()).toMatchObject([shared, own])

    // Public apps work on, and saving one leaves the unreadable file as it is.
    const ownPath = join(dirname(filePath), 'apps-own-server.enc')
    writeFileSync(ownPath, 'damaged')
    await store.updateApp(shared.appId, { botName: 'Harbor' })
    expect(await store.listApps()).toMatchObject([shared])
    expect(readFileSync(ownPath, 'utf-8')).toBe('damaged')
  })

  it('never loses the other apps when an app is saved over files that did not open', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { store, filePath } = makeStore()
    const app = (n: number, isOwnServer: boolean) => ({
      appId: isOwnServer
        ? larkAppKey(`cli_testapp0000000${n}`, 'open.feishu.example.com:8443')
        : `cli_testapp0000000${n}`,
      appSecret: `sec_${n}`,
      region: 'feishu' as const,
      botId: `bot-${n}`
    })
    const dir = () => dirname(filePath)
    const bots = async () => (await store.listApps()).map((entry) => entry.botId)
    const bytes = () => readdirSync(dir()).map((name) => readFileSync(join(dir(), name)))
    try {
      await store.saveApp(app(1, false))
      await store.saveApp(app(2, true))
      const old = bytes()

      useKeyStore('v10:', false)
      await expect(store.overwriteWithApp(app(3, true))).rejects.toThrow(CredentialDecryptionError)
      expect(bytes()).toEqual(old)

      useKeyStore()
      await store.overwriteWithApp(app(3, true))
      expect(await bots()).toEqual(['bot-1', 'bot-2', 'bot-3'])
      expect(readdirSync(dir())).toHaveLength(2)

      const sealed = bytes()
      useKeyStore('v11:')
      await store.overwriteWithApp(app(4, true))
      expect(await bots()).toEqual(['bot-4'])
      expect(bytes()).toEqual(expect.arrayContaining(sealed))

      // An ordinary save never replaces: `apps.enc` is gone, so only the file of own servers doesn't open.
      const before = bytes()
      useKeyStore('v12:')
      await expect(store.saveApp(app(5, true))).rejects.toThrow(CredentialDecryptionError)
      expect(bytes()).toEqual(before)
      await store.overwriteWithApp(app(5, true))
      expect(await bots()).toEqual(['bot-5'])
      expect(bytes()).toEqual(expect.arrayContaining(before))
    } finally {
      warn.mockRestore()
    }
  })

  it('takes over the apps of a bot that moves here while saved files do not open, but none of another bot', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { store, filePath } = makeStore()
    const app = (n: number, botId: string, isOwnServer = true) => ({
      appId: isOwnServer
        ? larkAppKey(`cli_testapp0000000${n}`, 'open.feishu.example.com:8443')
        : `cli_testapp0000000${n}`,
      appSecret: `sec_${n}`,
      region: 'feishu' as const,
      botId,
      updatedAt: '2027-01-01T00:00:00.000Z'
    })
    const service = new LarkHostService({
      userDataPath: dirname(filePath),
      credentialStore: store,
      getBots: () => [],
      seam: () => null,
      host: () => ({})
    })
    vi.spyOn(service.wsManager, 'connectApp').mockResolvedValue(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the id and the links are read
    const moved = { id: 'bot-moved', larkApps: [] } as unknown as Bot
    const arrive = (...apps: ReturnType<typeof app>[]) =>
      keepLarkApps(
        service,
        async () => {},
        moved,
        apps.map((credential) => ({
          credential,
          link: { appId: credential.appId, region: credential.region }
        }))
      )
    const ownPath = join(dirname(filePath), 'apps-own-server.enc')
    const copies = () =>
      readdirSync(dirname(filePath))
        .filter((name) => name.includes('.corrupt-'))
        .map((name) => readFileSync(join(dirname(filePath), name)))
    try {
      const theirs = await store.saveApp(app(1, 'bot-other', false))
      const damaged = Buffer.from([0x76, 0x31, 0x32, 0xff, 0xfe])
      writeFileSync(ownPath, damaged)

      useKeyStore('v10:', false)
      await expect(arrive(app(2, 'bot-moved'))).rejects.toThrow()
      expect(readFileSync(ownPath).equals(damaged)).toBe(true)

      useKeyStore()
      const own = app(2, 'bot-moved')
      expect(await arrive(own, app(1, 'bot-moved', false), app(3, 'bot-moved', false))).toEqual([
        own.appId,
        app(3, 'bot-moved', false).appId
      ])
      expect(copies()).toEqual([damaged])
      expect(await store.saveAppUnlessTaken(app(1, 'bot-moved', false))).toBeNull()
      expect((await store.getApp(theirs.appId))?.botId).toBe('bot-other')

      // `apps.enc` breaks while the host runs the app of another bot.
      await service.connectApp(theirs)
      writeFileSync(filePath, damaged)
      const last = app(4, 'bot-moved', false)
      expect(await arrive(app(1, 'bot-moved', false), last)).toEqual([last.appId])
      expect(copies()).toEqual([damaged, damaged])

      // A file that opens again by the second look still says whose app it is.
      const taken = await store.saveApp(app(5, 'bot-other'))
      for (const path of [filePath, ownPath]) {
        useKeyStore()
        const keyStore = getSecretStore()
        const closed = readFileSync(path)
        let isFirst = true
        setSecretStore({
          ...keyStore,
          decryptString: (sealed) => {
            if (isFirst && sealed.equals(closed)) {
              isFirst = false
              throw new Error('bad ciphertext')
            }
            return keyStore.decryptString(sealed)
          }
        })
        expect(await store.saveAppUnlessTaken(app(5, 'bot-moved'))).toBeNull()
        expect(isFirst).toBe(false)
        expect((await store.getApp(taken.appId))?.botId).toBe('bot-other')
      }
    } finally {
      service.stop()
      warn.mockRestore()
    }
  })

  it('keeps the file of own servers when it stops opening in the middle of an update or a delete', async () => {
    const { store, filePath } = makeStore()
    const app = (n: number) => ({
      appId: larkAppKey(`cli_testapp0000000${n}`, 'open.feishu.example.com:8443'),
      appSecret: `sec_${n}`,
      region: 'feishu' as const,
      botId: `bot-${n}`
    })
    await store.saveApp(app(1))
    await store.saveApp(app(2))
    const ownPath = join(dirname(filePath), 'apps-own-server.enc')
    const old = readFileSync(ownPath)
    for (const edit of [
      () => store.updateApp(app(1).appId, { botName: 'Scout' }),
      () => store.deleteApp(app(1).appId)
    ]) {
      useKeyStore()
      const keyStore = getSecretStore()
      let reads = 0
      setSecretStore({
        ...keyStore,
        decryptString: (sealed) => {
          reads += 1
          if (reads > 1) {
            throw new Error('bad ciphertext')
          }
          return keyStore.decryptString(sealed)
        }
      })
      await expect(edit()).rejects.toThrow(CredentialDecryptionError)
      expect(readFileSync(ownPath).equals(old)).toBe(true)
      expect(readdirSync(dirname(filePath))).toEqual(['apps-own-server.enc'])
    }
  })

  it('leaves `apps.enc` to another Orca that wrote it while an app of an own server was saved', async () => {
    const { store, filePath } = makeStore()
    const app = (appId: string) => ({
      appId,
      appSecret: 'sec_test',
      region: 'feishu' as const,
      botId: 'bot-scout'
    })
    const ownApp = app(larkAppKey('cli_testapp00000001', 'open.feishu.example.com:8443'))
    await store.saveApp(app('cli_testapp00000002'))
    const readable = statSync(filePath).ino
    await store.overwriteWithApp(ownApp)
    expect(statSync(filePath).ino).toBe(readable)

    useKeyStore('v11:')
    const keyStore = getSecretStore()
    const theirs = Buffer.from('OTHR: sealed by another Orca')
    setSecretStore({
      ...keyStore,
      encryptString: (text) => {
        writeFileSync(filePath, theirs)
        return keyStore.encryptString(text)
      }
    })
    await store.overwriteWithApp(ownApp)
    expect(readFileSync(filePath).equals(theirs)).toBe(true)
  })

  it('leaves no plain text beside `apps.enc` when writers collide or a delete fails', async () => {
    const { store, filePath } = makeStore()
    const ownApp = {
      appId: larkAppKey('cli_testapp00000001', 'open.feishu.example.com:8443'),
      appSecret: 'sec_own',
      region: 'feishu' as const,
      botId: 'bot-scout'
    }
    const contents = () =>
      readdirSync(dirname(filePath)).map((name) => readFileSync(join(dirname(filePath), name)))
    const copied = () =>
      contents()
        .filter((raw) => raw.toString('latin1', 0, 4) === 'v10:')
        .map((raw) => getSecretStore().decryptString(raw))
    await store.saveApp(ownApp)
    const damaged = Buffer.from('{"apps":{"1":{"appSecret":"sec_damaged')
    const second = Buffer.from('{"apps":{"2":{"appSecret":"sec_second')
    const third = Buffer.from('v11:third')

    writeFileSync(filePath, damaged)
    beforeFs.rename = () => writeFileSync(filePath, second)
    beforeFs.link = () => writeFileSync(filePath, third)
    await store.overwriteWithApp(ownApp)
    expect(readFileSync(filePath).equals(third)).toBe(true)
    expect(copied()).toEqual(
      expect.arrayContaining([damaged.toString('base64'), second.toString('base64')])
    )
    expect(contents().some((raw) => raw.includes('sec_'))).toBe(false)

    writeFileSync(filePath, damaged)
    beforeFs.rename = () => {}
    beforeFs.unlink = () => {
      throw Object.assign(new Error('unlink denied'), { code: 'EACCES' })
    }
    await expect(store.overwriteWithApp(ownApp)).rejects.toThrow('unlink denied')
    expect(copied()).toContain(damaged.toString('base64'))
    expect(contents().some((raw) => raw.includes('sec_'))).toBe(false)

    // Put back, the moved file is still the one in use: a failed delete must not empty it.
    writeFileSync(filePath, damaged)
    beforeFs.rename = () => writeFileSync(filePath, third)
    beforeFs.link = () => {}
    await expect(store.overwriteWithApp(ownApp)).rejects.toThrow('unlink denied')
    expect(readFileSync(filePath).equals(third)).toBe(true)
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

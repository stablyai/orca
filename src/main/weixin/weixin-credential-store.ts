// Per-bot encrypted credential store for one personal Weixin account (iLink bot token + base URL).
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { trustedWeixinBaseUrl } from './weixin-api-types'

const WeixinAccountCredentialSchema = lazyZodSchema(() =>
  z
    .object({
      ilinkBotId: z.string().min(1).max(128),
      botToken: z.string().min(1).max(512),
      baseUrl: z.string().min(1),
      botId: z.string().min(1),
      botName: z.string().min(1).max(128).optional(),
      /** The account that scanned the bind QR: shown as a hint, never trusted as the owner. */
      scanUserId: z.string().min(1).max(128).optional(),
      /** Set only by an explicit local confirmation, which is what inbound messages check. */
      ownerUserId: z.string().min(1).max(128).optional(),
      ownerName: z.string().min(1).max(128).optional(),
      updatedAt: z.string().min(1)
    })
    .refine((entry) => trustedWeixinBaseUrl(entry.baseUrl) !== null, {
      message: 'Weixin base URL must be an official https host'
    })
)

const WeixinAccountsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    accounts: z.record(z.string().min(1), WeixinAccountCredentialSchema)
  })
)

export type WeixinAccountCredential = {
  ilinkBotId: string
  botToken: string
  baseUrl: string
  botId: string
  botName?: string
  scanUserId?: string
  ownerUserId?: string
  ownerName?: string
  updatedAt: string
}

export type WeixinAccountCredentialInput = Omit<WeixinAccountCredential, 'updatedAt'> & {
  updatedAt?: string
}

export type WeixinAccountCredentialPatch = Partial<
  Omit<WeixinAccountCredential, 'ilinkBotId' | 'botToken' | 'baseUrl'>
>

export function defaultWeixinCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('weixin', userDataPath), 'accounts.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class WeixinCredentialStore {
  constructor(private readonly filePath: string = defaultWeixinCredentialStorePath()) {}

  get path(): string {
    return this.filePath
  }

  listAccounts(): Promise<WeixinAccountCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getAccount(ilinkBotId: string): Promise<WeixinAccountCredential | null> {
    return this.serialized(async () => (await this.readMap())[ilinkBotId] ?? null)
  }

  saveAccount(input: WeixinAccountCredentialInput): Promise<WeixinAccountCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const saved: WeixinAccountCredential = WeixinAccountCredentialSchema.parse({
        ...input,
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.ilinkBotId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated account entry. */
  overwriteWithAccount(input: WeixinAccountCredentialInput): Promise<WeixinAccountCredential> {
    return this.serialized(async () => {
      const saved: WeixinAccountCredential = WeixinAccountCredentialSchema.parse({
        ...input,
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'Weixin',
        this.filePath,
        JSON.stringify({ version: 1, accounts: { [saved.ilinkBotId]: saved } })
      )
      return saved
    })
  }

  updateAccount(
    ilinkBotId: string,
    patch: WeixinAccountCredentialPatch
  ): Promise<WeixinAccountCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[ilinkBotId]
      if (!existing) {
        return null
      }
      const next: WeixinAccountCredential = WeixinAccountCredentialSchema.parse({
        ...existing,
        ...patch,
        ilinkBotId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[ilinkBotId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteAccount(ilinkBotId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(ilinkBotId in map)) {
        return false
      }
      delete map[ilinkBotId]
      await this.writeMap(map)
      return true
    })
  }

  deleteAccountsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [ilinkBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(ilinkBotId)
          delete map[ilinkBotId]
        }
      }
      if (removed.length > 0) {
        await this.writeMap(map)
      }
      return removed
    })
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(`${this.filePath}.mutation`, operation)
  }

  private async readMap(): Promise<Record<string, WeixinAccountCredential>> {
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('Weixin', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('Weixin')
    }
    const parsed = WeixinAccountsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('Weixin')
    }
    return { ...parsed.data.accounts }
  }

  private async writeMap(accounts: Record<string, WeixinAccountCredential>): Promise<void> {
    if (Object.keys(accounts).length === 0) {
      try {
        await unlink(this.filePath)
      } catch (error) {
        if (!isEnoentError(error)) {
          throw error
        }
      }
      return
    }
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await chmod(dir, 0o700)
    } catch {}
    await writeEncryptedCredential(
      'Weixin',
      this.filePath,
      JSON.stringify({ version: 1, accounts })
    )
    await restrictCredentialFileToOwner(this.filePath)
  }
}

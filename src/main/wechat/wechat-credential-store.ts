// Per-bot encrypted credential store for local WeChat iLink bots (the token, owner id, base url).
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { WECHAT_BOT_ID_PATTERN } from '../../shared/connector-bot-wechat-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner
} from '../credentials/integration-credential-file'
import { WECHAT_ILINK_BASE_URL } from './wechat-api-client'

const WechatBotCredentialSchema = lazyZodSchema(() =>
  z.object({
    wechatBotId: z.string().regex(WECHAT_BOT_ID_PATTERN),
    token: z.string().min(1),
    botId: z.string().min(1),
    ownerUserId: z.string().min(1),
    ownerName: z.string().optional(),
    botName: z.string().optional(),
    baseUrl: z.string().min(1),
    installationId: z.string().min(1).optional(),
    updatedAt: z.string().min(1)
  })
)

const WechatBotsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(z.string().min(1), WechatBotCredentialSchema)
  })
)

export type WechatBotCredential = z.infer<typeof WechatBotCredentialSchema>
export type WechatBotCredentialInput = Omit<
  WechatBotCredential,
  'updatedAt' | 'installationId' | 'baseUrl'
> & {
  baseUrl?: string
  installationId?: string
  updatedAt?: string
}
export type WechatBotCredentialPatch = Partial<
  Omit<WechatBotCredential, 'wechatBotId' | 'installationId'>
>

export function defaultWechatCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('wechat', userDataPath), 'bots.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class WechatCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultWechatCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listBots(): Promise<WechatBotCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getBot(wechatBotId: string): Promise<WechatBotCredential | null> {
    return this.serialized(async () => (await this.readMap())[wechatBotId] ?? null)
  }

  getBotsForBot(botId: string): Promise<WechatBotCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveBot(input: WechatBotCredentialInput): Promise<WechatBotCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const saved: WechatBotCredential = WechatBotCredentialSchema.parse({
        ...input,
        baseUrl: input.baseUrl ?? WECHAT_ILINK_BASE_URL,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.wechatBotId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated bot entry. */
  overwriteWithBot(input: WechatBotCredentialInput): Promise<WechatBotCredential> {
    return this.serialized(async () => {
      const saved: WechatBotCredential = WechatBotCredentialSchema.parse({
        ...input,
        baseUrl: input.baseUrl ?? WECHAT_ILINK_BASE_URL,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'WeChat',
        this.filePath,
        JSON.stringify({ version: 1, bots: { [saved.wechatBotId]: saved } })
      )
      return saved
    })
  }

  deleteBot(wechatBotId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(wechatBotId in map)) {
        return false
      }
      delete map[wechatBotId]
      await this.writeMap(map)
      return true
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [wechatBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(wechatBotId)
          delete map[wechatBotId]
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

  private async readMap(): Promise<Record<string, WechatBotCredential>> {
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('WeChat', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('WeChat')
    }
    const parsed = WechatBotsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('WeChat')
    }
    return { ...parsed.data.bots }
  }

  private async writeMap(bots: Record<string, WechatBotCredential>): Promise<void> {
    if (Object.keys(bots).length === 0) {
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
    } catch {
      // The owner-only mode is best-effort; the sealed file is what matters.
    }
    // Sealed-only, like overwriteWithBot: a host without secret storage fails the write instead
    // of leaving the bot token as plaintext in bots.enc.
    await writeSealedConnectorCredentials(
      'WeChat',
      this.filePath,
      JSON.stringify({ version: 1, bots })
    )
    await restrictCredentialFileToOwner(this.filePath)
  }
}

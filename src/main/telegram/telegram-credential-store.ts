// Per-bot encrypted credential store for local Telegram bots.
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import {
  extractTelegramBotIdFromToken,
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_NUMERIC_ID_PATTERN
} from '../../shared/connector-bot-telegram-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  rewriteCredentialAfterRemoval,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'

const TelegramBotCredentialSchema = lazyZodSchema(() =>
  z
    .object({
      telegramBotId: z.string().regex(TELEGRAM_NUMERIC_ID_PATTERN),
      botToken: z.string().regex(TELEGRAM_BOT_TOKEN_PATTERN),
      botUsername: z.string().min(1),
      botName: z.string().optional(),
      botId: z.string().min(1),
      ownerUserId: z.string().min(1).optional(),
      ownerName: z.string().optional(),
      ownerUsername: z.string().optional(),
      canReadAllGroupMessages: z.boolean().optional(),
      canJoinGroups: z.boolean().optional(),
      hasTopicsEnabled: z.boolean().optional(),
      installationId: z.string().min(1).optional(),
      updatedAt: z.string().min(1)
    })
    .refine((entry) => extractTelegramBotIdFromToken(entry.botToken) === entry.telegramBotId, {
      message: 'Telegram bot token numeric prefix must match telegramBotId'
    })
)

const TelegramBotsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(z.string().min(1), TelegramBotCredentialSchema)
  })
)

export type TelegramBotCredential = {
  telegramBotId: string
  botToken: string
  botUsername: string
  botName?: string
  botId: string
  ownerUserId?: string
  ownerName?: string
  ownerUsername?: string
  canReadAllGroupMessages?: boolean
  canJoinGroups?: boolean
  hasTopicsEnabled?: boolean
  installationId?: string
  updatedAt: string
}

export type TelegramBotCredentialInput = Omit<
  TelegramBotCredential,
  'updatedAt' | 'installationId'
> & {
  installationId?: string
  updatedAt?: string
}

export type TelegramBotCredentialPatch = Partial<
  Omit<TelegramBotCredential, 'telegramBotId' | 'installationId'>
>

export function defaultTelegramCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('telegram', userDataPath), 'bots.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class TelegramCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultTelegramCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listBots(): Promise<TelegramBotCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getBot(telegramBotId: string): Promise<TelegramBotCredential | null> {
    return this.serialized(async () => (await this.readMap())[telegramBotId] ?? null)
  }

  getBotsForBot(botId: string): Promise<TelegramBotCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveBot(input: TelegramBotCredentialInput): Promise<TelegramBotCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const current = map[input.telegramBotId]
      const installationId =
        input.installationId ??
        (current?.botId === input.botId ? current.installationId : undefined) ??
        randomUUID()
      const saved: TelegramBotCredential = TelegramBotCredentialSchema.parse({
        ...input,
        installationId,
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.telegramBotId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated bot entry. */
  overwriteWithBot(input: TelegramBotCredentialInput): Promise<TelegramBotCredential> {
    return this.serialized(async () => {
      const saved: TelegramBotCredential = TelegramBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'Telegram',
        this.filePath,
        JSON.stringify({ version: 1, bots: { [saved.telegramBotId]: saved } })
      )
      return saved
    })
  }

  updateBot(
    telegramBotId: string,
    patch: TelegramBotCredentialPatch
  ): Promise<TelegramBotCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[telegramBotId]
      if (!existing) {
        return null
      }
      const next: TelegramBotCredential = TelegramBotCredentialSchema.parse({
        ...existing,
        ...patch,
        telegramBotId,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[telegramBotId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteBot(telegramBotId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(telegramBotId in map)) {
        return false
      }
      delete map[telegramBotId]
      await this.writeMap(map, true)
      return true
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [telegramBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(telegramBotId)
          delete map[telegramBotId]
        }
      }
      if (removed.length > 0) {
        await this.writeMap(map, true)
      }
      return removed
    })
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(`${this.filePath}.mutation`, operation)
  }

  private async readMap(): Promise<Record<string, TelegramBotCredential>> {
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('Telegram', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('Telegram')
    }
    const parsed = TelegramBotsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('Telegram')
    }
    return { ...parsed.data.bots }
  }

  private async writeMap(
    bots: Record<string, TelegramBotCredential>,
    removal = false
  ): Promise<void> {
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
    } catch {}
    const payload = JSON.stringify({ version: 1, bots })
    await (removal
      ? rewriteCredentialAfterRemoval('Telegram', this.filePath, payload)
      : writeEncryptedCredential('Telegram', this.filePath, payload))
    await restrictCredentialFileToOwner(this.filePath)
  }
}

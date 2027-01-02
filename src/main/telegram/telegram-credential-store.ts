// Per-bot encrypted credential store for local Telegram bots.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import * as z from 'zod'
import {
  extractTelegramBotIdFromToken,
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_NUMERIC_ID_PATTERN
} from '#shared/connector-bot-telegram-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { CredentialRecordFile } from '../credentials/credential-record-file'

export const TelegramBotCredentialSchema = lazyZodSchema(() =>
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

export class TelegramCredentialStore {
  private readonly file: CredentialRecordFile<TelegramBotCredential>

  constructor(filePath: string = defaultTelegramCredentialStorePath()) {
    this.file = new CredentialRecordFile(filePath, 'Telegram', 'bots', TelegramBotCredentialSchema)
  }

  get path(): string {
    return this.file.path
  }

  listBots(): Promise<TelegramBotCredential[]> {
    return this.file.serialized(async () => Object.values(await this.file.read()))
  }

  getBot(telegramBotId: string): Promise<TelegramBotCredential | null> {
    return this.file.serialized(async () => (await this.file.read())[telegramBotId] ?? null)
  }

  getBotsForBot(botId: string): Promise<TelegramBotCredential[]> {
    return this.file.serialized(async () =>
      Object.values(await this.file.read()).filter((entry) => entry.botId === botId)
    )
  }

  saveBot(input: TelegramBotCredentialInput): Promise<TelegramBotCredential> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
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
      await this.file.write(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated bot entry. */
  overwriteWithBot(input: TelegramBotCredentialInput): Promise<TelegramBotCredential> {
    return this.file.serialized(async () => {
      const saved: TelegramBotCredential = TelegramBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'Telegram',
        this.file.path,
        JSON.stringify({ version: 1, bots: { [saved.telegramBotId]: saved } })
      )
      return saved
    })
  }

  updateBot(
    telegramBotId: string,
    patch: TelegramBotCredentialPatch
  ): Promise<TelegramBotCredential | null> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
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
      await this.file.write(map)
      return next
    })
  }

  deleteBot(telegramBotId: string): Promise<boolean> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
      if (!(telegramBotId in map)) {
        return false
      }
      delete map[telegramBotId]
      await this.file.write(map)
      return true
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
      const removed: string[] = []
      for (const [telegramBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(telegramBotId)
          delete map[telegramBotId]
        }
      }
      if (removed.length > 0) {
        await this.file.write(map)
      }
      return removed
    })
  }
}

// Per-bot sealed credential store for local WeCom bots. The Secret is sealed with the host's secret store.
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { WECOM_BOT_ID_PATTERN } from '#shared/connector-bot-wecom-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isFileMissing } from '#shared/errors/errno-code'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileIsAbsent, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'

const SERVICE = 'WeCom'

const WeComBotCredentialSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().regex(WECOM_BOT_ID_PATTERN),
    secret: z.string().min(1).max(256),
    botId: z.string().min(1),
    ownerWeComUserId: z.string().min(1).optional(),
    installationId: z.string().min(1),
    updatedAt: z.string().min(1)
  })
)

const WeComBotsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    bots: z.record(z.string().min(1), WeComBotCredentialSchema)
  })
)

export type WeComBotCredential = {
  wecomBotId: string
  /** The WeCom Secret; never logged, and never put on a bot record. */
  secret: string
  botId: string
  ownerWeComUserId?: string
  installationId: string
  updatedAt: string
}

export type WeComBotCredentialInput = Omit<WeComBotCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type WeComBotCredentialPatch = Partial<
  Omit<WeComBotCredential, 'wecomBotId' | 'installationId' | 'secret'>
>

export function defaultWeComCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('wecom', userDataPath), 'bots.enc')
}

export class WeComCredentialStore {
  constructor(private readonly filePath: string = defaultWeComCredentialStorePath()) {}

  get path(): string {
    return this.filePath
  }

  listBots(): Promise<WeComBotCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getBot(wecomBotId: string): Promise<WeComBotCredential | null> {
    return this.serialized(async () => (await this.readMap())[wecomBotId] ?? null)
  }

  getBotsForBot(botId: string): Promise<WeComBotCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const current = map[input.wecomBotId]
      const installationId =
        input.installationId ??
        (current?.botId === input.botId ? current.installationId : undefined) ??
        randomUUID()
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId,
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.wecomBotId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated bot entry. */
  overwriteWithBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        SERVICE,
        this.filePath,
        JSON.stringify({ version: 1, bots: { [saved.wecomBotId]: saved } })
      )
      return saved
    })
  }

  updateBot(
    wecomBotId: string,
    patch: WeComBotCredentialPatch
  ): Promise<WeComBotCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[wecomBotId]
      if (!existing) {
        return null
      }
      const next: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...existing,
        ...patch,
        wecomBotId,
        secret: existing.secret,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[wecomBotId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteBot(wecomBotId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(wecomBotId in map)) {
        return false
      }
      delete map[wecomBotId]
      await this.writeMap(map)
      return true
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [wecomBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(wecomBotId)
          delete map[wecomBotId]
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

  private async readMap(): Promise<Record<string, WeComBotCredential>> {
    if (await credentialFileIsAbsent(this.filePath)) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken(SERVICE, raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError(SERVICE)
    }
    const parsed = WeComBotsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError(SERVICE)
    }
    return { ...parsed.data.bots }
  }

  private async writeMap(bots: Record<string, WeComBotCredential>): Promise<void> {
    if (Object.keys(bots).length === 0) {
      try {
        await unlink(this.filePath)
      } catch (error) {
        if (!isFileMissing(error)) {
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
    await writeEncryptedCredential(SERVICE, this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}

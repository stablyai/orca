// Per-bot encrypted credential store for local WeCom Smart Bots (智能机器人长连接).
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileIsAbsent, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { isFileMissing } from '#shared/errors/errno-code'

const WeComBotCredentialSchema = lazyZodSchema(() =>
  z.object({
    botWid: z.string().min(1),
    botId: z.string().min(1),
    secret: z.string().min(1),
    wsUrl: z.string().min(1).optional(),
    ownerUserId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    botName: z.string().optional(),
    replaceBotWid: z.string().min(1).optional(),
    installationId: z.string().min(1).optional(),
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
  botWid: string
  botId: string
  secret: string
  wsUrl?: string
  ownerUserId?: string
  ownerName?: string
  botName?: string
  /** Old WeCom BotID this link replaces once the new bot claims its owner (survives restarts). */
  replaceBotWid?: string
  installationId?: string
  updatedAt: string
}

export type WeComBotCredentialInput = Omit<WeComBotCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type WeComBotCredentialPatch = Partial<Omit<WeComBotCredential, 'botWid' | 'installationId'>>

export function defaultWeComCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('wecom', userDataPath), 'bots.enc')
}

export class WeComCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultWeComCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listBots(): Promise<WeComBotCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getBot(botWid: string): Promise<WeComBotCredential | null> {
    return this.serialized(async () => (await this.readMap())[botWid] ?? null)
  }

  getBotsForBot(botId: string): Promise<WeComBotCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const current = map[input.botWid]
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? current?.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.botWid] = saved
      await this.writeMap(map)
      return saved
    })
  }

  overwriteWithBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'WeCom',
        this.filePath,
        JSON.stringify({ version: 1, bots: { [saved.botWid]: saved } })
      )
      return saved
    })
  }

  updateBot(
    botWid: string,
    patch: WeComBotCredentialPatch,
    expected?: (existing: WeComBotCredential) => boolean
  ): Promise<WeComBotCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[botWid]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const merged: Record<string, unknown> = {
        ...existing,
        ...patch,
        botWid,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      }
      if (patch.replaceBotWid === undefined && 'replaceBotWid' in patch) {
        delete merged.replaceBotWid
      }
      const next: WeComBotCredential = WeComBotCredentialSchema.parse(merged)
      map[botWid] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteBot(botWid: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(botWid in map)) {
        return false
      }
      delete map[botWid]
      await this.writeMap(map)
      return true
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [botWid, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(botWid)
          delete map[botWid]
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
    const token = await readStoredCredentialToken('WeCom', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('WeCom')
    }
    const parsed = WeComBotsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('WeCom')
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
    } catch {
      // best-effort directory permission tightening
    }
    await writeEncryptedCredential('WeCom', this.filePath, JSON.stringify({ version: 1, bots }))
    await restrictCredentialFileToOwner(this.filePath)
  }
}

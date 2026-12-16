// Per-BotID encrypted credential store for WeCom AI bots that answer over the long connection.
import { WeComJobSchema, type WeComJob } from './wecom-reminders'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import type {
  WeComConnectionState,
  WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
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

const WeComBotCredentialSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().min(1),
    secret: z.string().min(1),
    botId: z.string().min(1),
    ownerWecomUserId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    botName: z.string().optional(),
    jobs: z.array(WeComJobSchema).max(100).optional(),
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
  /** The BotID in WeCom's admin console; the connection's identity and its reply account. */
  wecomBotId: string
  /** The long-connection Secret. Never logged, never returned to a client. */
  secret: string
  /** The Orca bot this connection answers for. */
  botId: string
  ownerWecomUserId?: string
  ownerName?: string
  botName?: string
  jobs?: WeComJob[]
  installationId?: string
  updatedAt: string
}

export type WeComBotCredentialInput = Omit<WeComBotCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type WeComBotCredentialPatch = Partial<
  Omit<WeComBotCredential, 'wecomBotId' | 'installationId'>
>

/** What a client may see: everything but the Secret. */
export type WeComBotPublic = Omit<
  WeComBotCredential,
  'jobs' | 'secret' | 'installationId' | 'updatedAt'
>

export type WeComBotRuntimeFace = {
  connectionState: WeComConnectionState
  failureReason?: WeComFailureReason
}

export function defaultWeComCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('wecom', userDataPath), 'bots.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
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
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomId(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      const prior = map[saved.wecomBotId]
      if (
        prior?.installationId &&
        prior.installationId === saved.installationId &&
        prior.botId === saved.botId &&
        prior.ownerWecomUserId === saved.ownerWecomUserId
      ) {
        saved.jobs = prior.jobs
      }
      map[saved.wecomBotId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically replaces an unreadable store with one validated bot, so recovery reconnects at once. */
  overwriteWithBot(input: WeComBotCredentialInput): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomId(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'WeCom',
        this.filePath,
        JSON.stringify({ version: 1, bots: { [saved.wecomBotId]: saved } })
      )
      return saved
    })
  }

  updateBot(
    wecomBotId: string,
    patch: WeComBotCredentialPatch,
    expected?: (existing: WeComBotCredential) => boolean
  ): Promise<WeComBotCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[wecomBotId]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const next: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...existing,
        ...patch,
        wecomBotId,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[wecomBotId] = next
      await this.writeMap(map)
      return next
    })
  }

  changeJobs<T>(credential: WeComBotCredential, edit: (jobs: WeComJob[]) => T): Promise<T> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const current = map[credential.wecomBotId]
      if (
        !current ||
        !credential.installationId ||
        current.installationId !== credential.installationId ||
        current.botId !== credential.botId ||
        !current.ownerWecomUserId ||
        current.ownerWecomUserId !== credential.ownerWecomUserId
      ) {
        throw new Error('wecom_binding_changed')
      }
      const jobs = current.jobs ?? []
      const result = edit(jobs)
      current.jobs = jobs
      await this.writeMap(map)
      return result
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
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    let raw: Buffer
    try {
      raw = await readFile(this.filePath)
    } catch (error: unknown) {
      // A profile folder removed under this host reads as no saved bot, never as a crash.
      if (isEnoentError(error)) {
        return {}
      }
      throw error
    }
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
    await writeEncryptedCredential('WeCom', this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}

function randomId(): string {
  return randomUUID()
}

// Per-robot encrypted credential store for local DingTalk robots (Stream mode).
import { randomUUID } from 'node:crypto'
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

const DingTalkAppCredentialSchema = lazyZodSchema(() =>
  z.object({
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    botId: z.string().min(1),
    robotName: z.string().optional(),
    ownerStaffId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    origin: z.enum(['qr', 'manual']).optional(),
    cardTemplateId: z.string().min(1).optional(),
    installationId: z.string().min(1).optional(),
    updatedAt: z.string().min(1)
  })
)

const DingTalkAppsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    apps: z.record(z.string().min(1), DingTalkAppCredentialSchema)
  })
)

export type DingTalkAppCredential = {
  clientId: string
  clientSecret: string
  botId: string
  robotName?: string
  ownerStaffId?: string
  ownerName?: string
  origin?: 'qr' | 'manual'
  /** An app-scoped AI card template; absent uses DingTalk's public one. */
  cardTemplateId?: string
  installationId?: string
  updatedAt: string
}

export type DingTalkAppCredentialInput = Omit<
  DingTalkAppCredential,
  'updatedAt' | 'installationId'
> & {
  installationId?: string
  updatedAt?: string
}

export type DingTalkAppCredentialPatch = Partial<
  Omit<DingTalkAppCredential, 'clientId' | 'installationId'>
>

export function defaultDingTalkCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('dingtalk', userDataPath), 'apps.enc')
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export class DingTalkCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultDingTalkCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listApps(): Promise<DingTalkAppCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getApp(clientId: string): Promise<DingTalkAppCredential | null> {
    return this.serialized(async () => (await this.readMap())[clientId] ?? null)
  }

  getAppsForBot(botId: string): Promise<DingTalkAppCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveApp(input: DingTalkAppCredentialInput): Promise<DingTalkAppCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const saved: DingTalkAppCredential = DingTalkAppCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.clientId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated app entry. */
  overwriteWithApp(input: DingTalkAppCredentialInput): Promise<DingTalkAppCredential> {
    return this.serialized(async () => {
      const saved: DingTalkAppCredential = DingTalkAppCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'DingTalk',
        this.filePath,
        JSON.stringify({ version: 1, apps: { [saved.clientId]: saved } })
      )
      return saved
    })
  }

  updateApp(
    clientId: string,
    patch: DingTalkAppCredentialPatch,
    expected?: (existing: DingTalkAppCredential) => boolean
  ): Promise<DingTalkAppCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[clientId]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const next: DingTalkAppCredential = DingTalkAppCredentialSchema.parse({
        ...existing,
        ...patch,
        clientId,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[clientId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteApp(clientId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(clientId in map)) {
        return false
      }
      delete map[clientId]
      await this.writeMap(map)
      return true
    })
  }

  deleteAppsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [clientId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(clientId)
          delete map[clientId]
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

  private async readMap(): Promise<Record<string, DingTalkAppCredential>> {
    if (!(await credentialFileExists(this.filePath))) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('DingTalk', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('DingTalk')
    }
    const parsed = DingTalkAppsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('DingTalk')
    }
    return { ...parsed.data.apps }
  }

  private async writeMap(apps: Record<string, DingTalkAppCredential>): Promise<void> {
    if (Object.keys(apps).length === 0) {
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
    const payload = JSON.stringify({ version: 1, apps })
    await writeEncryptedCredential('DingTalk', this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}

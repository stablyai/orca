// Per-app encrypted credential store for local Feishu/Lark Custom Apps.
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import {
  LarkGroupMsgStatusSchema,
  LarkRegionSchema,
  LarkOwnerDmSelectionSchema,
  type LarkOwnerDmSelection,
  type LarkGroupMsgStatus,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { credentialFileIsAbsent, inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { isFileMissing } from '../../shared/errors/errno-code'

const LarkAppCredentialSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string().min(1),
    appSecret: z.string().min(1),
    region: LarkRegionSchema,
    botId: z.string().min(1),
    ownerOpenId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    tenantName: z.string().optional(),
    botOpenId: z.string().min(1).optional(),
    botName: z.string().optional(),
    groupMsgStatus: LarkGroupMsgStatusSchema.optional(),
    appEnabled: z.boolean().optional(),
    canSendReplies: z.boolean().optional(),
    installationId: z.string().min(1).optional(),
    ownerDmSelection: LarkOwnerDmSelectionSchema.optional(),
    ownerDmRevision: z.string().optional(),
    ownerDmBindingId: z.string().optional(),
    updatedAt: z.string().min(1)
  })
)

const LarkAppsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    apps: z.record(z.string().min(1), LarkAppCredentialSchema)
  })
)

export type LarkAppCredential = {
  appId: string
  appSecret: string
  region: LarkRegion
  botId: string
  ownerOpenId?: string
  ownerName?: string
  tenantName?: string
  botOpenId?: string
  botName?: string
  groupMsgStatus?: LarkGroupMsgStatus
  appEnabled?: boolean
  canSendReplies?: boolean
  installationId?: string
  ownerDmSelection?: LarkOwnerDmSelection
  ownerDmRevision?: string
  ownerDmBindingId?: string
  updatedAt: string
}

export type LarkAppCredentialInput = Omit<LarkAppCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type LarkAppCredentialPatch = Partial<Omit<LarkAppCredential, 'appId' | 'installationId'>>

export function defaultLarkCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('lark', userDataPath), 'apps.enc')
}

export class LarkCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultLarkCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listApps(): Promise<LarkAppCredential[]> {
    return this.serialized(async () => Object.values(await this.readMap()))
  }

  getApp(appId: string): Promise<LarkAppCredential | null> {
    return this.serialized(async () => (await this.readMap())[appId] ?? null)
  }

  getAppsForBot(botId: string): Promise<LarkAppCredential[]> {
    return this.serialized(async () =>
      Object.values(await this.readMap()).filter((entry) => entry.botId === botId)
    )
  }

  saveApp(input: LarkAppCredentialInput): Promise<LarkAppCredential> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const current = map[input.appId]
      const sameInstallation =
        current &&
        current.installationId === input.installationId &&
        current.botId === input.botId &&
        current.region === input.region
      const sameBinding = sameInstallation && current.ownerOpenId === input.ownerOpenId
      const preservedSend =
        input.canSendReplies === undefined &&
        current?.botId === input.botId &&
        current.region === input.region &&
        current.canSendReplies !== undefined
          ? { canSendReplies: current.canSendReplies }
          : {}
      const saved: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...preservedSend,
        ...(sameBinding
          ? { ownerDmSelection: current.ownerDmSelection, ownerDmRevision: current.ownerDmRevision }
          : {}),
        ...input,
        installationId:
          input.installationId && sameInstallation ? input.installationId : randomUUID(),
        ownerDmBindingId: sameBinding ? current.ownerDmBindingId : randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      if (!sameBinding) {
        delete saved.ownerDmSelection
        delete saved.ownerDmRevision
      }
      map[saved.appId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /** Atomically overwrites an unreadable store with a single validated app entry. */
  overwriteWithApp(input: LarkAppCredentialInput): Promise<LarkAppCredential> {
    return this.serialized(async () => {
      const saved: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      await writeSealedConnectorCredentials(
        'Lark',
        this.filePath,
        JSON.stringify({ version: 1, apps: { [saved.appId]: saved } })
      )
      return saved
    })
  }

  withApp<T>(
    appId: string,
    expected: (app: LarkAppCredential) => boolean,
    work: (app: LarkAppCredential) => Promise<T>
  ): Promise<T | null> {
    return this.serialized(async () => {
      const app = (await this.readMap())[appId]
      return app && expected(app) ? work(app) : null
    })
  }

  updateApp(
    appId: string,
    patch: LarkAppCredentialPatch,
    expected?: (existing: LarkAppCredential) => boolean,
    beforeUpdate?: () => Promise<void>
  ): Promise<LarkAppCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[appId]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      if (beforeUpdate) {
        await beforeUpdate()
        if (expected && !expected(existing)) {
          return null
        }
      }
      const reassigned =
        ('ownerOpenId' in patch && patch.ownerOpenId !== existing.ownerOpenId) ||
        (patch.botId !== undefined && patch.botId !== existing.botId) ||
        (patch.region !== undefined && patch.region !== existing.region)
      const next: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...existing,
        ...patch,
        appId,
        installationId:
          (patch.botId !== undefined && patch.botId !== existing.botId) ||
          (patch.region !== undefined && patch.region !== existing.region)
            ? randomUUID()
            : existing.installationId,
        ownerDmBindingId: reassigned
          ? randomUUID()
          : (patch.ownerDmBindingId ?? existing.ownerDmBindingId),
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      if (reassigned) {
        delete next.ownerDmSelection
        delete next.ownerDmRevision
      }
      map[appId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteApp(
    appId: string,
    expected?: (entry: LarkAppCredential) => boolean,
    cleanup?: () => Promise<void>
  ): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(appId in map) || (expected && !expected(map[appId]))) {
        return false
      }
      await cleanup?.()
      delete map[appId]
      await this.writeMap(map)
      return true
    })
  }

  deleteAppsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const removed: string[] = []
      for (const [appId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(appId)
          delete map[appId]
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

  private async readMap(): Promise<Record<string, LarkAppCredential>> {
    if (await credentialFileIsAbsent(this.filePath)) {
      return {}
    }
    const raw = await readFile(this.filePath)
    const token = await readStoredCredentialToken('Lark', raw)
    if (!token) {
      return {}
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(token)
    } catch {
      throw new CredentialDecryptionError('Lark')
    }
    const parsed = LarkAppsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new CredentialDecryptionError('Lark')
    }
    return { ...parsed.data.apps }
  }

  private async writeMap(apps: Record<string, LarkAppCredential>): Promise<void> {
    if (Object.keys(apps).length === 0) {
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
    const payload = JSON.stringify({ version: 1, apps })
    await writeEncryptedCredential('Lark', this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}

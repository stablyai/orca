// Per-app encrypted credential store for local Feishu/Lark Custom Apps.
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import {
  LarkGroupModeSchema,
  LarkGroupMsgStatusSchema,
  LarkRegionSchema,
  type LarkGroupMode,
  type LarkGroupMsgStatus,
  type LarkRegion
} from '../../shared/connector-bot-lark-contract'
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
    groupMode: LarkGroupModeSchema.optional(),
    activationPending: z.boolean().optional(),
    installationId: z.string().min(1).optional(),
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
  groupMode?: LarkGroupMode
  activationPending?: boolean
  installationId?: string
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

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/**
 * On-disk form. Builds before mention-only reject `not_requested` outright (a whole file fails to
 * parse), so a mention-only entry is stored with no status and `larkAppFromStorage` derives it
 * back from `groupMode`. Downgrading and writing again loses `groupMode`/`activationPending` (the
 * older schema strips unknown keys), which reads back as the legacy all-group-messages mode.
 */
function larkAppForStorage(app: LarkAppCredential): LarkAppCredential {
  return app.groupMsgStatus === 'not_requested' ? { ...app, groupMsgStatus: undefined } : app
}

/** A mention-only entry without a stored status is `not_requested` again, never `missing`. */
function larkAppFromStorage(app: LarkAppCredential): LarkAppCredential {
  return app.groupMsgStatus === undefined && app.groupMode === 'mention_only'
    ? { ...app, groupMsgStatus: 'not_requested' }
    : app
}

function larkAppsForStorage(
  apps: Record<string, LarkAppCredential>
): Record<string, LarkAppCredential> {
  return Object.fromEntries(
    Object.entries(apps).map(([appId, app]) => [appId, larkAppForStorage(app)])
  )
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
      const saved: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomUUID(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      map[saved.appId] = saved
      await this.writeMap(map)
      return saved
    })
  }

  /**
   * Saves only while `expect` still holds once the write lock is taken, so a request that started
   * before a disconnect, a re-add for another agent or a reinstall cannot resurrect or overwrite the
   * record that replaced it. `merge` runs under the same lock to fold in what the store learned
   * meanwhile (a pairing) instead of writing the snapshot taken before the network call.
   */
  saveAppGuarded(
    input: LarkAppCredentialInput,
    guard: {
      expect: (existing: LarkAppCredential | null) => boolean
      merge?: (existing: LarkAppCredential | null) => LarkAppCredentialInput
    }
  ): Promise<LarkAppCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[input.appId] ?? null
      if (!guard.expect(existing)) {
        return null
      }
      const next = guard.merge ? guard.merge(existing) : input
      const saved: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...next,
        installationId: next.installationId ?? randomUUID(),
        updatedAt: next.updatedAt ?? new Date().toISOString()
      })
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
        JSON.stringify({ version: 1, apps: { [saved.appId]: larkAppForStorage(saved) } })
      )
      return saved
    })
  }

  updateApp(
    appId: string,
    patch: LarkAppCredentialPatch,
    expected?: (existing: LarkAppCredential) => boolean
  ): Promise<LarkAppCredential | null> {
    return this.serialized(async () => {
      const map = await this.readMap()
      const existing = map[appId]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const next: LarkAppCredential = LarkAppCredentialSchema.parse({
        ...existing,
        ...patch,
        appId,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[appId] = next
      await this.writeMap(map)
      return next
    })
  }

  deleteApp(appId: string): Promise<boolean> {
    return this.serialized(async () => {
      const map = await this.readMap()
      if (!(appId in map)) {
        return false
      }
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
    if (!(await credentialFileExists(this.filePath))) {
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
    return Object.fromEntries(
      Object.entries(parsed.data.apps).map(([appId, app]) => [appId, larkAppFromStorage(app)])
    )
  }

  private async writeMap(apps: Record<string, LarkAppCredential>): Promise<void> {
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
    const payload = JSON.stringify({ version: 1, apps: larkAppsForStorage(apps) })
    await writeEncryptedCredential('Lark', this.filePath, payload)
    await restrictCredentialFileToOwner(this.filePath)
  }
}

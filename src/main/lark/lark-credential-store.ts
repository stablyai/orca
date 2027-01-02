// Per-app encrypted credential store for local Feishu/Lark Custom Apps.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import * as z from 'zod'
import {
  LarkGroupMsgStatusSchema,
  LarkRegionSchema,
  type LarkGroupMsgStatus,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../bots/core/profile-state-root'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import { LarkAppFiles } from './lark-app-files'

export const LarkAppCredentialSchema = lazyZodSchema(() =>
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
    updatedAt: z.string().min(1)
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

function nextApp(input: LarkAppCredentialInput, current?: LarkAppCredential): LarkAppCredential {
  const preservedSend =
    input.canSendReplies === undefined &&
    current?.botId === input.botId &&
    current.region === input.region &&
    current.canSendReplies !== undefined
      ? { canSendReplies: current.canSendReplies }
      : {}
  return LarkAppCredentialSchema.parse({
    ...preservedSend,
    ...input,
    installationId:
      input.installationId && current?.installationId === input.installationId
        ? input.installationId
        : randomUUID(),
    updatedAt: input.updatedAt ?? new Date().toISOString()
  })
}

export class LarkCredentialStore {
  private readonly file: LarkAppFiles<LarkAppCredential>

  constructor(filePath: string = defaultLarkCredentialStorePath()) {
    this.file = new LarkAppFiles(filePath, LarkAppCredentialSchema)
  }

  get path(): string {
    return this.file.path
  }

  listApps(): Promise<LarkAppCredential[]> {
    return this.file.serialized(async () => Object.values(await this.file.read()))
  }

  getApp(appId: string): Promise<LarkAppCredential | null> {
    return this.file.serialized(async () => (await this.file.read())[appId] ?? null)
  }

  getAppsForBot(botId: string): Promise<LarkAppCredential[]> {
    return this.file.serialized(async () =>
      Object.values(await this.file.read()).filter((entry) => entry.botId === botId)
    )
  }

  saveApp(input: LarkAppCredentialInput): Promise<LarkAppCredential> {
    return this.file.serialized(() => this.save(input.appId, (current) => nextApp(input, current)))
  }

  /** `saveApp`, also over files that don't open: a copy of each is kept. */
  saveAppOrReplace(input: LarkAppCredentialInput): Promise<LarkAppCredential> {
    return this.saveOrReplace(input.appId, (current) => nextApp(input, current))
  }

  /** `saveAppOrReplace`, but null, and nothing saved, while another bot has the app. */
  saveAppUnlessTaken(input: LarkAppCredentialInput): Promise<LarkAppCredential | null> {
    return this.saveOrReplace(input.appId, (current) =>
      current && current.botId !== input.botId ? null : nextApp(input, current)
    )
  }

  /** `saveApp` for a store that didn't open: apps that open by now stay, and a copy of the rest is kept. */
  overwriteWithApp(input: LarkAppCredentialInput): Promise<LarkAppCredential> {
    return this.file.serialized(() =>
      this.file.overwriteWith(input.appId, (current) => nextApp(input, current))
    )
  }

  private saveOrReplace<R extends LarkAppCredential | null>(
    appId: string,
    next: (current?: LarkAppCredential) => R
  ): Promise<R> {
    return this.file.serialized(async () => {
      try {
        return await this.save(appId, next)
      } catch (error) {
        if (error instanceof CredentialDecryptionError) {
          return this.file.overwriteWith(appId, next)
        }
        throw error
      }
    })
  }

  private async save<R extends LarkAppCredential | null>(
    appId: string,
    next: (current?: LarkAppCredential) => R
  ): Promise<R> {
    const map = await this.file.read()
    const saved = next(map[appId])
    if (saved) {
      map[appId] = saved
      await this.file.write(map, [appId])
    }
    return saved
  }

  updateApp(
    appId: string,
    patch: LarkAppCredentialPatch,
    expected?: (existing: LarkAppCredential) => boolean
  ): Promise<LarkAppCredential | null> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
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
      await this.file.write(map, [appId])
      return next
    })
  }

  deleteApp(appId: string): Promise<boolean> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
      if (!(appId in map)) {
        return false
      }
      delete map[appId]
      await this.file.write(map, [appId])
      return true
    })
  }

  deleteAppsForBot(botId: string): Promise<string[]> {
    return this.file.serialized(async () => {
      const map = await this.file.read()
      const removed: string[] = []
      for (const [appId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(appId)
          delete map[appId]
        }
      }
      if (removed.length > 0) {
        await this.file.write(map, removed)
      }
      return removed
    })
  }
}

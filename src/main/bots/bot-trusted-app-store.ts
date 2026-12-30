// Per-profile trusted local app registry for unattended per-project bot ensure.
// Stores only SHA-256 token hashes (mode 0o600, durable atomic writes); never persists or logs raw tokens.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import type { BotAgent } from '#shared/bot-types'
import {
  BOT_PRESET_ID_PATTERN,
  isExternalKeyInNamespaces,
  normalizeTrustedAppNamespaces,
  normalizeTrustedAppPresetIds,
  SHA256_HEX_PATTERN,
  TRUSTED_APP_ID_PATTERN,
  TRUSTED_APP_MAX_NAMESPACES,
  TRUSTED_APP_MAX_PRESET_IDS,
  TRUSTED_APP_NAMESPACE_PATTERN,
  type TrustedBotAppSummary
} from '#shared/bots/bot-trusted-app'
import { BOT_AGENTS } from '#shared/bots/core/bot-agents'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'

export const TRUSTED_BOT_APPS_SCHEMA_VERSION = 1
const APP_TOKEN_PREFIX = 'orca_app_'

export function trustedBotAppsFile(userDataPath: string): string {
  return join(userDataPath, 'bot-trusted-apps.json')
}

const StoredTrustedAppSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string().regex(TRUSTED_APP_ID_PATTERN),
    displayName: z.string().min(1).max(64),
    allowedNamespaces: z
      .array(z.string().regex(TRUSTED_APP_NAMESPACE_PATTERN))
      .min(1)
      .max(TRUSTED_APP_MAX_NAMESPACES),
    allowedPresetIds: z
      .array(z.string().regex(BOT_PRESET_ID_PATTERN))
      .min(1)
      .max(TRUSTED_APP_MAX_PRESET_IDS)
      .optional(),
    defaultAgent: z.enum(BOT_AGENTS).optional(),
    tokenHash: z.string().regex(SHA256_HEX_PATTERN),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    lastUsedAt: z.number().int().nonnegative().optional(),
    lastExternalKey: z.string().min(1).max(256).optional()
  })
)

const StoredTrustedAppsFileSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(TRUSTED_BOT_APPS_SCHEMA_VERSION),
    apps: z.record(z.string(), StoredTrustedAppSchema)
  })
)

type StoredTrustedApp = z.infer<typeof StoredTrustedAppSchema>
type StoredTrustedAppsFile = z.infer<typeof StoredTrustedAppsFileSchema>

export class TrustedAppStoreError extends Error {
  constructor(
    readonly code:
      | 'trusted_app_not_registered'
      | 'trusted_app_unauthorized'
      | 'trusted_app_scope_denied',
    message: string
  ) {
    super(message)
    this.name = 'TrustedAppStoreError'
  }
}

function getOwnApp(
  apps: Readonly<Record<string, StoredTrustedApp>>,
  appId: string
): StoredTrustedApp | undefined {
  return Object.hasOwn(apps, appId) ? apps[appId] : undefined
}

function hashAppToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function mintAppToken(): { token: string; tokenHash: string } {
  const token = `${APP_TOKEN_PREFIX}${randomBytes(32).toString('hex')}`
  return { token, tokenHash: hashAppToken(token) }
}

function hashesEqual(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex, 'hex')
  const b = Buffer.from(actualHex, 'hex')
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

function toSummary(entry: StoredTrustedApp): TrustedBotAppSummary {
  return {
    appId: entry.appId,
    displayName: entry.displayName,
    allowedNamespaces: [...entry.allowedNamespaces],
    ...(entry.allowedPresetIds ? { allowedPresetIds: [...entry.allowedPresetIds] } : {}),
    ...(entry.defaultAgent ? { defaultAgent: entry.defaultAgent } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(entry.lastUsedAt !== undefined ? { lastUsedAt: entry.lastUsedAt } : {}),
    ...(entry.lastExternalKey ? { lastExternalKey: entry.lastExternalKey } : {})
  }
}

export type RegisterTrustedAppInput = {
  appId: string
  displayName: string
  allowedNamespaces?: readonly string[]
  allowedPresetIds?: readonly string[]
  defaultAgent?: BotAgent
  rotateToken?: boolean
}

export type RegisterTrustedAppResult = {
  status: 'registered' | 'updated'
  app: TrustedBotAppSummary
  /** Returned only on initial registration or explicit token rotation; never persisted in plaintext. */
  appToken?: string
}

export class TrustedBotAppStore {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: () => string) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => undefined)
    return next
  }

  private async readState(): Promise<StoredTrustedAppsFile> {
    const path = this.filePath()
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (isFileMissing(error)) {
        return { schemaVersion: TRUSTED_BOT_APPS_SCHEMA_VERSION, apps: {} }
      }
      throw error
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      throw new Error('trusted_apps_store_corrupt')
    }
    const parsed = StoredTrustedAppsFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new Error('trusted_apps_store_corrupt')
    }
    return parsed.data
  }

  private async writeState(state: StoredTrustedAppsFile): Promise<void> {
    const path = this.filePath()
    const payload = `${JSON.stringify(state, null, 2)}\n`
    await writeSecureFileAsync(path, payload, { durable: 'compatible' })
  }

  async list(): Promise<TrustedBotAppSummary[]> {
    const state = await this.readState()
    return Object.values(state.apps)
      .map(toSummary)
      .sort((a, b) => a.appId.localeCompare(b.appId))
  }

  register(input: RegisterTrustedAppInput): Promise<RegisterTrustedAppResult> {
    return this.serialize(async () => {
      const state = await this.readState()
      const existing = getOwnApp(state.apps, input.appId)
      const allowedNamespaces = normalizeTrustedAppNamespaces(input.appId, input.allowedNamespaces)
      const allowedPresetIds = normalizeTrustedAppPresetIds(input.allowedPresetIds)
      const now = Date.now()
      const minted = !existing || input.rotateToken === true ? mintAppToken() : null
      const tokenHash = minted ? minted.tokenHash : existing ? existing.tokenHash : ''
      const next = StoredTrustedAppSchema.parse({
        appId: input.appId,
        displayName: input.displayName.trim(),
        allowedNamespaces,
        ...(allowedPresetIds ? { allowedPresetIds } : {}),
        ...(input.defaultAgent ? { defaultAgent: input.defaultAgent } : {}),
        tokenHash,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(existing?.lastUsedAt !== undefined ? { lastUsedAt: existing.lastUsedAt } : {}),
        ...(existing?.lastExternalKey ? { lastExternalKey: existing.lastExternalKey } : {})
      })
      state.apps[input.appId] = next
      await this.writeState(state)
      return {
        status: existing ? 'updated' : 'registered',
        app: toSummary(next),
        ...(minted ? { appToken: minted.token } : {})
      }
    })
  }

  revoke(appId: string): Promise<{ revoked: boolean }> {
    return this.serialize(async () => {
      const state = await this.readState()
      if (!getOwnApp(state.apps, appId)) {
        return { revoked: false }
      }
      delete state.apps[appId]
      await this.writeState(state)
      return { revoked: true }
    })
  }

  rotateToken(appId: string): Promise<{ app: TrustedBotAppSummary; appToken: string }> {
    return this.serialize(async () => {
      const state = await this.readState()
      const existing = getOwnApp(state.apps, appId)
      if (!existing) {
        throw new TrustedAppStoreError(
          'trusted_app_not_registered',
          `Trusted app "${appId}" is not registered.`
        )
      }
      const minted = mintAppToken()
      const next = StoredTrustedAppSchema.parse({
        ...existing,
        tokenHash: minted.tokenHash,
        updatedAt: Date.now()
      })
      state.apps[appId] = next
      await this.writeState(state)
      return { app: toSummary(next), appToken: minted.token }
    })
  }

  /** Read-only verification of app registration, capability token, and namespace before reading external paths. */
  async authenticate(input: {
    appId: string
    appToken: string
    externalKey: string
  }): Promise<TrustedBotAppSummary> {
    const state = await this.readState()
    const entry = getOwnApp(state.apps, input.appId)
    if (!entry) {
      throw new TrustedAppStoreError(
        'trusted_app_not_registered',
        `Trusted app "${input.appId}" is not registered. Ordinary callers must use \`orca bot create --offer\`, or enroll this app in Orca desktop.`
      )
    }
    if (!input.appToken || !hashesEqual(entry.tokenHash, hashAppToken(input.appToken))) {
      throw new TrustedAppStoreError(
        'trusted_app_unauthorized',
        `Invalid capability token for trusted app "${input.appId}".`
      )
    }
    if (!isExternalKeyInNamespaces(input.externalKey, entry.allowedNamespaces)) {
      throw new TrustedAppStoreError(
        'trusted_app_scope_denied',
        `External key "${input.externalKey}" is outside the allowed namespaces for "${input.appId}" (${entry.allowedNamespaces.join(', ')}).`
      )
    }
    return toSummary(entry)
  }

  /** Verifies app enrollment, capability token (constant-time), namespace scope, and preset scope. */
  verify(input: {
    appId: string
    appToken: string
    externalKey: string
    presetId?: string
  }): Promise<TrustedBotAppSummary> {
    return this.serialize(async () => {
      const state = await this.readState()
      const entry = getOwnApp(state.apps, input.appId)
      if (!entry) {
        throw new TrustedAppStoreError(
          'trusted_app_not_registered',
          `Trusted app "${input.appId}" is not registered. Ordinary callers must use \`orca bot create --offer\`, or enroll this app in Orca desktop.`
        )
      }
      if (!input.appToken || !hashesEqual(entry.tokenHash, hashAppToken(input.appToken))) {
        throw new TrustedAppStoreError(
          'trusted_app_unauthorized',
          `Invalid capability token for trusted app "${input.appId}".`
        )
      }
      if (!isExternalKeyInNamespaces(input.externalKey, entry.allowedNamespaces)) {
        throw new TrustedAppStoreError(
          'trusted_app_scope_denied',
          `External key "${input.externalKey}" is outside the allowed namespaces for "${input.appId}" (${entry.allowedNamespaces.join(', ')}).`
        )
      }
      if (
        input.presetId &&
        entry.allowedPresetIds &&
        !entry.allowedPresetIds.includes(input.presetId)
      ) {
        throw new TrustedAppStoreError(
          'trusted_app_scope_denied',
          `Preset "${input.presetId}" is not allowed for trusted app "${input.appId}".`
        )
      }
      const now = Date.now()
      state.apps[input.appId] = {
        ...entry,
        lastUsedAt: now,
        lastExternalKey: input.externalKey
      }
      await this.writeState(state)
      return toSummary(state.apps[input.appId]!)
    })
  }
}

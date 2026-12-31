import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  OUTBOUND_AGENT_EVENT_TYPES,
  type OutboundAgentEventType,
  type OutboundWebhookDiagnostics,
  type OutboundWebhookFilters,
  type OutboundWebhookPausedReason,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from '../../../credentials/electron-sync-secret-sealing'
import { maskWebhookUrl } from './outbound-webhook-url-guard'

export const MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS = 64

const STORE_FILENAME = 'outbound-webhooks.json'
const SCHEMA_VERSION = 1

export type StoreLoadFailureCode = 'store_unreadable' | 'store_corrupt' | 'store_invalid_schema'

export type StoredField = { kind: 'sealed'; value: string } | { kind: 'plaintext'; value: string }

export type CommittedWebhookRecord = Readonly<{
  id: string
  name: string | null
  urlDisplay: string
  /** Null when sealed credentials could not be unsealed or plaintext opt-in is disabled; raw field is preserved on disk. */
  url: string | null
  secret: string | null
  rawUrlField: Readonly<StoredField>
  rawSecretField: Readonly<StoredField>
  events: readonly OutboundAgentEventType[]
  filters: Readonly<OutboundWebhookFilters>
  /** Persisted user intent (never overwritten by transient secret unavailability). */
  enabled: boolean
  /** Authoritatively revoked when the owning paired device lost access. */
  revoked: boolean
  createdByDeviceId: string | null
  operationId: string | null
  operationFingerprint: string | null
  createdAt: number
  updatedAt: number
  generation: number
}>

export type OutboundWebhookStoreOptions = {
  /** Active profile storage directory selected at startup; empty disables disk persistence (test-only store-less runtimes). */
  profileDirectory: string
  allowPlaintext?: boolean
  secretStore?: SecretStore
}

const PersistedStoreSchema = lazyZodSchema(() => {
  const storedField = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('sealed'), value: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('plaintext'), value: z.string().min(1) }).strict()
  ])
  const filters = z
    .object({
      workspaceId: z.string().trim().min(1).max(512).optional(),
      sessionId: z.string().trim().min(1).max(512).optional(),
      dispatchId: z.string().trim().min(1).max(512).optional(),
      agent: z.string().trim().min(1).max(128).optional()
    })
    .strict()
  const diagnostics = z
    .object({
      lastDeliveryAt: z.number().finite().nullable(),
      lastStatus: z.number().int().nullable(),
      lastError: z.string().max(256).nullable(),
      consecutiveFailures: z.number().int().min(0),
      droppedCount: z.number().int().min(0)
    })
    .strict()
  const subscription = z
    .object({
      id: z.string().min(1).max(128),
      name: z.string().min(1).max(128).nullable(),
      urlDisplay: z.string().min(1).max(1024),
      url: storedField,
      secret: storedField,
      events: z
        .array(z.enum(OUTBOUND_AGENT_EVENT_TYPES))
        .min(1)
        .max(OUTBOUND_AGENT_EVENT_TYPES.length),
      filters,
      enabled: z.boolean(),
      revoked: z.boolean().optional(),
      pausedReason: z.enum(['device_revoked', 'secret_unreadable']).nullable().optional(),
      createdByDeviceId: z.string().min(1).max(256).nullable(),
      operationId: z.string().min(1).max(128).nullable(),
      operationFingerprint: z.string().min(1).max(128).nullable().optional(),
      createdAt: z.number().finite(),
      updatedAt: z.number().finite(),
      diagnostics
    })
    .strict()
  return z
    .object({
      schemaVersion: z.literal(SCHEMA_VERSION),
      subscriptions: z.array(subscription).max(MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS)
    })
    .strict()
    .refine(
      (data) =>
        new Set(data.subscriptions.map((item) => item.id)).size === data.subscriptions.length,
      { message: 'Duplicate subscription id' }
    )
})

type PersistedStoreFile = z.infer<typeof PersistedStoreSchema>
type PersistedSubscriptionRecord = PersistedStoreFile['subscriptions'][number]

export function defaultWebhookDiagnostics(): OutboundWebhookDiagnostics {
  return {
    lastDeliveryAt: null,
    lastStatus: null,
    lastError: null,
    consecutiveFailures: 0,
    droppedCount: 0
  }
}

export function deriveWebhookPausedReason(
  record: Pick<CommittedWebhookRecord, 'revoked' | 'url' | 'secret'>
): OutboundWebhookPausedReason | null {
  if (record.revoked) {
    return 'device_revoked'
  }
  if (record.url === null || record.secret === null) {
    return 'secret_unreadable'
  }
  return null
}

export function isWebhookEffectivelyEnabled(
  record: Pick<CommittedWebhookRecord, 'enabled' | 'revoked' | 'url' | 'secret'>
): boolean {
  return record.enabled && deriveWebhookPausedReason(record) === null
}

export function toOutboundWebhookView(
  record: CommittedWebhookRecord,
  diagnostics: OutboundWebhookDiagnostics
): OutboundWebhookView {
  const pausedReason = deriveWebhookPausedReason(record)
  return {
    id: record.id,
    name: record.name,
    urlDisplay: record.urlDisplay,
    events: [...record.events],
    filters: { ...record.filters },
    enabled: record.enabled && pausedReason === null,
    pausedReason,
    createdByDeviceId: record.createdByDeviceId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    diagnostics: { ...diagnostics }
  }
}

function plaintextAllowed(options: OutboundWebhookStoreOptions): boolean {
  // Explicit boolean option overrides environment variable so `allowPlaintext: false` always stays strict.
  return options.allowPlaintext ?? process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT === '1'
}

function resolveSecretStore(options: OutboundWebhookStoreOptions): SecretStore | null {
  if (options.secretStore) {
    return options.secretStore
  }
  return hasSecretStore() ? getSecretStore() : null
}

type SealingAvailability = 'available' | 'unsupported' | 'error'

async function probeSealingAvailability(store: SecretStore): Promise<SealingAvailability> {
  if (store.encryptStringAsync) {
    if (isElectronSyncEncryptionAvailable(store)) {
      return 'available'
    }
    if (!store.refreshStatus) {
      return 'error'
    }
    try {
      const live = await store.refreshStatus()
      return live.electronSyncAvailable ? 'available' : 'unsupported'
    } catch {
      return 'error'
    }
  }
  return store.isEncryptionAvailable() ? 'available' : 'unsupported'
}

async function sealValueAsync(
  plain: string,
  options: OutboundWebhookStoreOptions
): Promise<StoredField> {
  const store = resolveSecretStore(options)
  if (store) {
    const availability = await probeSealingAvailability(store)
    if (availability === 'available') {
      // Propagate sealing failures instead of silently downgrading to plaintext.
      const cipher = await sealElectronSyncSecret(plain, store)
      return { kind: 'sealed', value: cipher.toString('base64') }
    }
    if (availability === 'error') {
      throw new Error(
        'secret_storage_unavailable: Could not verify host secret sealing availability; refusing plaintext fallback'
      )
    }
  }
  if (plaintextAllowed(options)) {
    return { kind: 'plaintext', value: plain }
  }
  throw new Error(
    'secret_storage_unavailable: Host secret sealing is unavailable; configure Orca host secret storage or opt in explicitly with ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT=1'
  )
}

async function unsealValueAsync(
  field: StoredField,
  options: OutboundWebhookStoreOptions
): Promise<string | null> {
  if (field.kind === 'plaintext') {
    return plaintextAllowed(options) ? field.value : null
  }
  const store = resolveSecretStore(options)
  if (!store || (await probeSealingAvailability(store)) !== 'available') {
    return null
  }
  try {
    return await unsealElectronSyncSecret(Buffer.from(field.value, 'base64'), store)
  } catch {
    return null
  }
}

export class OutboundWebhookStoreError extends Error {
  constructor(
    readonly code: StoreLoadFailureCode | 'store_acl_degraded' | 'store_unconfigured',
    message: string
  ) {
    super(message)
    this.name = 'OutboundWebhookStoreError'
  }
}

export class OutboundWebhookStore {
  private readonly filePath: string
  private snapshot: ReadonlyMap<string, CommittedWebhookRecord> = new Map()
  private loaded = false
  private loadFailureCode: StoreLoadFailureCode | null = null
  private aclDegraded = false

  constructor(private readonly options: OutboundWebhookStoreOptions) {
    this.filePath = options.profileDirectory ? join(options.profileDirectory, STORE_FILENAME) : ''
  }

  isConfigured(): boolean {
    return this.filePath.length > 0
  }

  isLoaded(): boolean {
    return this.loaded
  }

  getLoadFailureCode(): StoreLoadFailureCode | null {
    return this.loadFailureCode
  }

  isAclDegraded(): boolean {
    return this.aclDegraded
  }

  getCommittedSnapshot(): ReadonlyMap<string, CommittedWebhookRecord> {
    return this.snapshot
  }

  hasUnreadableCredentials(): boolean {
    for (const record of this.snapshot.values()) {
      if (record.url === null || record.secret === null) {
        return true
      }
    }
    return false
  }

  hasRecoverableEnabledCredentials(): boolean {
    for (const record of this.snapshot.values()) {
      if (record.enabled && !record.revoked && (record.url === null || record.secret === null)) {
        return true
      }
    }
    return false
  }

  /** Attempts to unseal previously unreadable records once secret storage recovers, preserving user intent and revocations. */
  async retryUnsealUnreadable(): Promise<boolean> {
    if (!this.loaded || this.loadFailureCode !== null || !this.hasUnreadableCredentials()) {
      return false
    }
    let recovered = false
    const nextSnapshot = new Map(this.snapshot)
    for (const [id, record] of this.snapshot) {
      if (record.url !== null && record.secret !== null) {
        continue
      }
      const [url, secret] = await Promise.all([
        record.url !== null
          ? Promise.resolve(record.url)
          : unsealValueAsync(record.rawUrlField, this.options),
        record.secret !== null
          ? Promise.resolve(record.secret)
          : unsealValueAsync(record.rawSecretField, this.options)
      ])
      if (url !== record.url || secret !== record.secret) {
        recovered = true
        nextSnapshot.set(id, {
          ...record,
          url,
          secret,
          urlDisplay: record.urlDisplay || (url ? maskWebhookUrl(url) : '<sealed-url>'),
          generation: record.generation + 1
        })
      }
    }
    if (recovered) {
      this.snapshot = nextSnapshot
    }
    return recovered
  }

  /** Loads and strictly validates the profile-scoped store file, returning initial diagnostics per subscription. */
  async load(): Promise<Map<string, OutboundWebhookDiagnostics>> {
    const loadedDiagnostics = new Map<string, OutboundWebhookDiagnostics>()
    if (!this.filePath) {
      this.snapshot = new Map()
      this.loadFailureCode = null
      this.loaded = true
      return loadedDiagnostics
    }
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf-8')
    } catch (error) {
      if (isFileMissing(error)) {
        this.snapshot = new Map()
        this.loadFailureCode = null
        this.loaded = true
        return loadedDiagnostics
      }
      this.loadFailureCode = 'store_unreadable'
      this.loaded = true
      console.warn('[outbound-webhooks] Failed to read outbound-webhooks.json:', error)
      return loadedDiagnostics
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      this.loadFailureCode = 'store_corrupt'
      this.loaded = true
      console.warn('[outbound-webhooks] Failed to parse outbound-webhooks.json:', error)
      return loadedDiagnostics
    }
    const validated = PersistedStoreSchema.safeParse(parsedJson)
    if (!validated.success) {
      this.loadFailureCode = 'store_invalid_schema'
      this.loaded = true
      console.warn(
        '[outbound-webhooks] Invalid outbound-webhooks.json schema:',
        validated.error.issues[0]?.message ?? 'validation_failed'
      )
      return loadedDiagnostics
    }

    const nextSnapshot = new Map<string, CommittedWebhookRecord>()
    for (const item of validated.data.subscriptions) {
      const [url, secret] = await Promise.all([
        unsealValueAsync(item.url, this.options),
        unsealValueAsync(item.secret, this.options)
      ])
      const revoked = item.revoked ?? item.pausedReason === 'device_revoked'
      const existing = this.snapshot.get(item.id)
      nextSnapshot.set(item.id, {
        id: item.id,
        name: item.name,
        urlDisplay: item.urlDisplay || (url ? maskWebhookUrl(url) : '<sealed-url>'),
        url,
        secret,
        rawUrlField: { ...item.url },
        rawSecretField: { ...item.secret },
        events: [...new Set(item.events)],
        filters: { ...item.filters },
        enabled: item.enabled,
        revoked,
        createdByDeviceId: item.createdByDeviceId,
        operationId: item.operationId,
        operationFingerprint: item.operationFingerprint ?? null,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        generation: existing ? existing.generation + 1 : 1
      })
      loadedDiagnostics.set(item.id, { ...item.diagnostics })
    }
    this.snapshot = nextSnapshot
    this.loadFailureCode = null
    this.loaded = true
    return loadedDiagnostics
  }

  assertReadable(): void {
    if (this.loadFailureCode !== null) {
      throw new OutboundWebhookStoreError(
        this.loadFailureCode,
        `Outbound webhook store is unavailable (${this.loadFailureCode})`
      )
    }
  }

  assertWritable(): void {
    this.assertReadable()
    if (this.aclDegraded) {
      throw new OutboundWebhookStoreError(
        'store_acl_degraded',
        'Outbound webhook store is paused because file permissions could not be restricted'
      )
    }
  }

  async sealCredentials(
    url: string,
    secret: string
  ): Promise<{
    urlDisplay: string
    rawUrlField: StoredField
    rawSecretField: StoredField
  }> {
    const [rawUrlField, rawSecretField] = await Promise.all([
      sealValueAsync(url, this.options),
      sealValueAsync(secret, this.options)
    ])
    return {
      urlDisplay: maskWebhookUrl(url),
      rawUrlField,
      rawSecretField
    }
  }

  async sealSecret(secret: string): Promise<StoredField> {
    return sealValueAsync(secret, this.options)
  }

  /** Atomically publishes an immutable snapshot; memory swaps only inside onPublished after rename succeeds. */
  async commitSnapshot(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    readDiagnostics: (record: CommittedWebhookRecord) => OutboundWebhookDiagnostics,
    hooks?: {
      shouldPublish?: () => boolean
      onPublished?: () => void
    }
  ): Promise<boolean> {
    this.assertWritable()
    if (!this.filePath) {
      if (hooks?.shouldPublish && !hooks.shouldPublish()) {
        return false
      }
      this.snapshot = nextSnapshot
      hooks?.onPublished?.()
      return true
    }

    const payload: PersistedStoreFile = {
      schemaVersion: SCHEMA_VERSION,
      subscriptions: [...nextSnapshot.values()].map((record): PersistedSubscriptionRecord => ({
        id: record.id,
        name: record.name,
        urlDisplay: record.urlDisplay,
        url: { ...record.rawUrlField },
        secret: { ...record.rawSecretField },
        events: [...record.events],
        filters: { ...record.filters },
        enabled: record.enabled,
        revoked: record.revoked,
        pausedReason: record.revoked ? 'device_revoked' : null,
        createdByDeviceId: record.createdByDeviceId,
        operationId: record.operationId,
        operationFingerprint: record.operationFingerprint,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        diagnostics: { ...readDiagnostics(record) }
      }))
    }

    let published = false
    try {
      const restricted = await writeSecureFileAsync(
        this.filePath,
        JSON.stringify(payload, null, 2),
        {
          durable: 'compatible',
          shouldPublish: hooks?.shouldPublish,
          onPublished: () => {
            published = true
            this.snapshot = nextSnapshot
            hooks?.onPublished?.()
          }
        }
      )
      if (!published) {
        return false
      }
      if (!restricted) {
        // File was published on disk, but Windows ACL restriction could not be confirmed: pause further writes without rolling back memory.
        this.aclDegraded = true
        console.warn(
          '[outbound-webhooks] Published outbound-webhooks.json without restricted Windows ACL; pausing outbound webhook store'
        )
      }
      return true
    } catch (error) {
      if (published) {
        // Never roll back memory to a pre-rename snapshot once the file was already replaced on disk.
        console.warn(
          '[outbound-webhooks] Post-publish durability step failed after outbound-webhooks.json was replaced:',
          error
        )
        return true
      }
      throw error
    }
  }
}

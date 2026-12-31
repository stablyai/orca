import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  normalizeOutboundWebhookFilters,
  validatePersistedOutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-filters'
import { isValidWebhookSecretFormat } from '#shared/outbound-webhooks/outbound-webhook-secret'
import {
  OUTBOUND_AGENT_EVENT_TYPES,
  type OutboundAgentEventType,
  type OutboundWebhookDiagnostics,
  type OutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  verifyExistingSecureFileAsync,
  writeSecureFileAsync
} from '#shared/secure-storage/secure-file-async-write'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import {
  sealWebhookFieldAsync,
  unsealWebhookFieldAsync,
  type StoredField
} from './outbound-webhook-sealing'
import { maskWebhookUrl } from './outbound-webhook-url-guard'

export type { StoredField }

export const MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS = 64

const STORE_FILENAME = 'outbound-webhooks.json'
const SCHEMA_VERSION = 1

export type StoreLoadFailureCode = 'store_unreadable' | 'store_corrupt' | 'store_invalid_schema'

export type CommittedWebhookRecord = Readonly<{
  id: string
  name: string | null
  urlDisplay: string
  /** Null until unsealed (or while secret storage is unavailable); raw field is preserved on disk. */
  url: string | null
  secret: string | null
  /** True once this record's credentials were created in-process or probed by unsealing. */
  unsealAttempted: boolean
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
      executionHostId: z.string().trim().min(1).max(512).optional(),
      workspaceId: z.string().trim().min(1).max(512).optional(),
      sessionId: z.string().trim().min(1).max(512).optional(),
      dispatchId: z.string().trim().min(1).max(512).optional(),
      agent: z.string().trim().min(1).max(128).optional()
    })
    .strict()
    .superRefine((value, ctx) => {
      const error = validatePersistedOutboundWebhookFilters(value)
      if (error) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: error })
      }
    })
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

export class OutboundWebhookStoreError extends Error {
  constructor(
    readonly code: StoreLoadFailureCode | 'store_paused' | 'store_unconfigured',
    message: string
  ) {
    super(message)
    this.name = 'OutboundWebhookStoreError'
  }
}

export class OutboundWebhookStore {
  private readonly filePath: string
  private readonly activeUnsealById = new Map<string, { rawKey: string; promise: Promise<void> }>()
  private snapshot: ReadonlyMap<string, CommittedWebhookRecord> = new Map()
  private generationCounter = 0
  private loaded = false
  private loadFailureCode: StoreLoadFailureCode | null = null
  private aclDegraded = false

  constructor(private readonly options: OutboundWebhookStoreOptions) {
    this.filePath = options.profileDirectory ? join(options.profileDirectory, STORE_FILENAME) : ''
  }

  /** Read-only next monotonic generation; counter advances only when loadStructure or commitSnapshot publishes. */
  peekNextGeneration(): number {
    return this.generationCounter + 1
  }

  private advanceGenerationTo(records: Iterable<Pick<CommittedWebhookRecord, 'generation'>>): void {
    for (const record of records) {
      if (record.generation > this.generationCounter) {
        this.generationCounter = record.generation
      }
    }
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

  /** Lock-free, per-subscription deduplicated unsealing keyed by raw sealed fields so enable/disable edits still receive completed credentials. */
  unsealRecordIfNeeded(id: string, onApplied?: () => void): Promise<void> {
    const record = this.snapshot.get(id)
    if (!record || (record.url !== null && record.secret !== null)) {
      return Promise.resolve()
    }
    const rawKey = `${record.rawUrlField.kind}:${record.rawUrlField.value}\0${record.rawSecretField.kind}:${record.rawSecretField.value}`
    const existing = this.activeUnsealById.get(id)
    if (existing && existing.rawKey === rawKey) {
      return existing.promise
    }
    const run = this.probeUnsealRecord(record)
      .then((unsealed) => {
        if (this.applyUnsealedRecord(id, record.rawUrlField, record.rawSecretField, unsealed)) {
          onApplied?.()
        }
      })
      .finally(() => {
        if (this.activeUnsealById.get(id)?.promise === run) {
          this.activeUnsealById.delete(id)
        }
      })
    this.activeUnsealById.set(id, { rawKey, promise: run })
    return run
  }

  /** Lock-free async credential probe for one record; never mutates store state or blocks unrelated mutations. */
  async probeUnsealRecord(
    record: Pick<CommittedWebhookRecord, 'url' | 'secret' | 'rawUrlField' | 'rawSecretField'>
  ): Promise<{ url: string | null; secret: string | null }> {
    const [url, rawSecret] = await Promise.all([
      record.url !== null
        ? Promise.resolve(record.url)
        : unsealWebhookFieldAsync(record.rawUrlField, this.options),
      record.secret !== null
        ? Promise.resolve(record.secret)
        : unsealWebhookFieldAsync(record.rawSecretField, this.options)
    ])
    const secret = rawSecret !== null && isValidWebhookSecretFormat(rawSecret) ? rawSecret : null
    return { url, secret }
  }

  /** Synchronously applies probed credentials whenever the record's raw fields still match (survives non-credential generation bumps). */
  applyUnsealedRecord(
    id: string,
    rawUrl: Readonly<StoredField>,
    rawSecret: Readonly<StoredField>,
    unsealed: { url: string | null; secret: string | null }
  ): boolean {
    if (!this.loaded || this.loadFailureCode !== null) {
      return false
    }
    const current = this.snapshot.get(id)
    if (
      !current ||
      current.rawUrlField.kind !== rawUrl.kind ||
      current.rawUrlField.value !== rawUrl.value ||
      current.rawSecretField.kind !== rawSecret.kind ||
      current.rawSecretField.value !== rawSecret.value
    ) {
      return false
    }
    const nextUrl = current.url ?? unsealed.url
    const nextSecret = current.secret ?? unsealed.secret
    if (nextUrl === current.url && nextSecret === current.secret && current.unsealAttempted) {
      return false
    }
    const nextSnapshot = new Map(this.snapshot)
    nextSnapshot.set(id, {
      ...current,
      url: nextUrl,
      secret: nextSecret,
      unsealAttempted: true,
      urlDisplay: current.urlDisplay || (nextUrl ? maskWebhookUrl(nextUrl) : '<sealed-url>')
    })
    this.snapshot = nextSnapshot
    return nextUrl !== null && nextSecret !== null
  }

  /** Reads, validates and permission-verifies outbound-webhooks.json without performing slow keychain IPC under lock. */
  async loadStructure(): Promise<Map<string, OutboundWebhookDiagnostics>> {
    const loadedDiagnostics = new Map<string, OutboundWebhookDiagnostics>()
    if (!this.filePath) {
      this.snapshot = new Map()
      this.loadFailureCode = null
      this.aclDegraded = false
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
        this.aclDegraded = false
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

    const restricted = await verifyExistingSecureFileAsync(this.filePath)
    this.aclDegraded = !restricted
    if (this.aclDegraded) {
      console.warn(
        '[outbound-webhooks] outbound-webhooks.json permissions could not be restricted on load; pausing outbound webhook store'
      )
    }

    const nextSnapshot = new Map<string, CommittedWebhookRecord>()
    let nextGen = this.generationCounter
    for (const item of validated.data.subscriptions) {
      // Fail closed if either persisted revocation field indicates device revocation.
      const revoked = item.revoked === true || item.pausedReason === 'device_revoked'
      nextGen += 1
      nextSnapshot.set(item.id, {
        id: item.id,
        name: item.name,
        urlDisplay: item.urlDisplay || '<sealed-url>',
        url: null,
        secret: null,
        unsealAttempted: false,
        rawUrlField: { ...item.url },
        rawSecretField: { ...item.secret },
        events: [...new Set(item.events)],
        filters: normalizeOutboundWebhookFilters(item.filters),
        enabled: item.enabled,
        revoked,
        createdByDeviceId: item.createdByDeviceId,
        operationId: item.operationId,
        operationFingerprint: item.operationFingerprint ?? null,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        generation: nextGen
      })
      loadedDiagnostics.set(item.id, { ...item.diagnostics })
    }
    this.generationCounter = nextGen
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
        'store_paused',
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
      sealWebhookFieldAsync(url, this.options),
      sealWebhookFieldAsync(secret, this.options)
    ])
    return {
      urlDisplay: maskWebhookUrl(url),
      rawUrlField,
      rawSecretField
    }
  }

  async sealSecret(secret: string): Promise<StoredField> {
    return sealWebhookFieldAsync(secret, this.options)
  }

  /** Atomically publishes an immutable snapshot; preserves live unsealed credentials and skips memory overwrite for diagnostics-only flushes. */
  async commitSnapshot(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    readDiagnostics: (record: CommittedWebhookRecord) => OutboundWebhookDiagnostics,
    hooks?: {
      shouldPublish?: () => boolean
      onPublished?: () => void
      keepCurrentSnapshot?: boolean
    }
  ): Promise<boolean> {
    this.assertWritable()
    const applyPublished = (): void => {
      if (!hooks?.keepCurrentSnapshot) {
        this.snapshot = mergePreservedUnsealedCredentials(this.snapshot, nextSnapshot)
        this.advanceGenerationTo(nextSnapshot.values())
      }
      hooks?.onPublished?.()
    }
    if (!this.filePath) {
      if (hooks?.shouldPublish && !hooks.shouldPublish()) {
        return false
      }
      applyPublished()
      return true
    }

    const payload: PersistedStoreFile = PersistedStoreSchema.parse({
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
    })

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
            applyPublished()
          }
        }
      )
      if (!published) {
        return false
      }
      if (!restricted) {
        // File was published on disk, but file permissions could not be confirmed: pause further writes without rolling back memory.
        this.aclDegraded = true
        console.warn(
          '[outbound-webhooks] Published outbound-webhooks.json without restricted permissions; pausing outbound webhook store'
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

/** Retains lock-free unsealed credentials completed while an unrelated commit was staging on disk. */
function mergePreservedUnsealedCredentials(
  liveSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
  nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>
): ReadonlyMap<string, CommittedWebhookRecord> {
  let merged: Map<string, CommittedWebhookRecord> | null = null
  for (const [id, nextRecord] of nextSnapshot) {
    if (nextRecord.url !== null && nextRecord.secret !== null) {
      continue
    }
    const live = liveSnapshot.get(id)
    if (
      !live ||
      live.rawUrlField.kind !== nextRecord.rawUrlField.kind ||
      live.rawUrlField.value !== nextRecord.rawUrlField.value ||
      live.rawSecretField.kind !== nextRecord.rawSecretField.kind ||
      live.rawSecretField.value !== nextRecord.rawSecretField.value
    ) {
      continue
    }
    const url = nextRecord.url ?? live.url
    const secret = nextRecord.secret ?? live.secret
    const unsealAttempted = nextRecord.unsealAttempted || live.unsealAttempted
    if (
      url !== nextRecord.url ||
      secret !== nextRecord.secret ||
      unsealAttempted !== nextRecord.unsealAttempted
    ) {
      merged ??= new Map(nextSnapshot)
      merged.set(id, { ...nextRecord, url, secret, unsealAttempted })
    }
  }
  return merged ?? nextSnapshot
}

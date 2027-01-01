import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  normalizeOutboundWebhookFilters,
  validateOutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-filters'
import { isValidWebhookSecretFormat } from '#shared/outbound-webhooks/outbound-webhook-secret'
import {
  OUTBOUND_AGENT_EVENT_TYPES,
  OutboundWebhookError,
  type OutboundAgentEventType,
  type OutboundWebhookFilters
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  verifyExistingSecureFileAsync,
  writeSecureFileAsync
} from '#shared/secure-storage/secure-file-async-write'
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
import { preserveRecoveredCredentials } from './outbound-webhook-records'
import { maskWebhookUrl } from './outbound-webhook-url-guard'

export const MAX_OUTBOUND_WEBHOOK_SUBSCRIPTIONS = 64

const STORE_FILENAME = 'outbound-webhooks.json'
const SCHEMA_VERSION = 1

export type StoredField = { kind: 'sealed'; value: string } | { kind: 'plaintext'; value: string }
export type StoreLoadFailureCode = 'store_unreadable' | 'store_corrupt' | 'store_invalid_schema'

export type CommittedWebhookRecord = Readonly<{
  id: string
  name: string | null
  urlDisplay: string
  /** Null when stored credentials cannot currently be unsealed; raw fields remain preserved on disk. */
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
  /** Active profile storage directory; empty disables disk persistence (in-memory test runtimes). */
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
      const error = validateOutboundWebhookFilters(value)
      if (error) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: error })
      }
    })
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
      revoked: z.boolean(),
      createdByDeviceId: z.string().min(1).max(256).nullable(),
      operationId: z.string().min(1).max(128).nullable(),
      operationFingerprint: z.string().min(1).max(128).nullable(),
      createdAt: z.number().finite(),
      updatedAt: z.number().finite()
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

export class OutboundWebhookStoreError extends Error {
  constructor(
    readonly code: StoreLoadFailureCode | 'store_paused',
    message: string
  ) {
    super(message)
    this.name = 'OutboundWebhookStoreError'
  }
}

function plaintextAllowed(options: OutboundWebhookStoreOptions): boolean {
  return options.allowPlaintext ?? process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT === '1'
}

function resolveSecretStore(options: OutboundWebhookStoreOptions): SecretStore | null {
  if (options.secretStore) {
    return options.secretStore
  }
  return hasSecretStore() ? getSecretStore() : null
}

async function probeSealingAvailability(
  store: SecretStore,
  mode: 'seal' | 'unseal'
): Promise<'available' | 'unsupported' | 'weak_sync' | 'error'> {
  if (store.encryptStringAsync) {
    if (mode === 'seal') {
      if (store.refreshStatus) {
        try {
          const live = await store.refreshStatus()
          if (!live.electronSyncAvailable) {
            return 'unsupported'
          }
        } catch {
          return 'error'
        }
      } else if (!isElectronSyncEncryptionAvailable(store)) {
        return 'error'
      }
      const sealing = store.describeSealing?.()
      return sealing && sealing.kind !== 'none' ? 'available' : 'unsupported'
    }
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
  if (!store.isEncryptionAvailable()) {
    return 'unsupported'
  }
  if (mode === 'unseal') {
    return 'available'
  }
  const sealing = store.describeSealing?.()
  return sealing && sealing.kind !== 'none' ? 'available' : 'weak_sync'
}

export class OutboundWebhookStore {
  private readonly filePath: string
  private snapshot: ReadonlyMap<string, CommittedWebhookRecord> = new Map()
  private generationCounter = 0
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

  getSnapshot(): ReadonlyMap<string, CommittedWebhookRecord> {
    return this.snapshot
  }

  peekNextGeneration(): number {
    return this.generationCounter + 1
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

  async sealField(plain: string): Promise<StoredField> {
    const store = resolveSecretStore(this.options)
    if (store) {
      const availability = await probeSealingAvailability(store, 'seal')
      if (availability === 'available') {
        const cipher = await sealElectronSyncSecret(plain, store)
        return { kind: 'sealed', value: cipher.toString('base64') }
      }
      if (availability === 'error' || availability === 'weak_sync') {
        const sealing = store.describeSealing?.()
        throw new OutboundWebhookError(
          'secret_storage_unavailable',
          sealing?.kind === 'none'
            ? sealing.reason
            : 'Could not verify protected host secret sealing; refusing plaintext fallback'
        )
      }
    }
    if (plaintextAllowed(this.options)) {
      return { kind: 'plaintext', value: plain }
    }
    throw new OutboundWebhookError(
      'secret_storage_unavailable',
      'Host secret sealing is unavailable; configure Orca host secret storage or opt in explicitly with ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT=1'
    )
  }

  private async unsealField(field: StoredField): Promise<string | null> {
    if (field.kind === 'plaintext') {
      return plaintextAllowed(this.options) ? field.value : null
    }
    const store = resolveSecretStore(this.options)
    if (!store || (await probeSealingAvailability(store, 'unseal')) !== 'available') {
      return null
    }
    try {
      return await unsealElectronSyncSecret(Buffer.from(field.value, 'base64'), store)
    } catch {
      return null
    }
  }

  async sealCredentials(
    url: string,
    secret: string
  ): Promise<{ urlDisplay: string; rawUrlField: StoredField; rawSecretField: StoredField }> {
    const [rawUrlField, rawSecretField] = await Promise.all([
      this.sealField(url),
      this.sealField(secret)
    ])
    return { urlDisplay: maskWebhookUrl(url), rawUrlField, rawSecretField }
  }

  /** Reads, validates, permission-checks and unseals persisted subscriptions without ever clobbering corrupt files. */
  async load(): Promise<void> {
    if (!this.filePath) {
      this.snapshot = new Map()
      this.loadFailureCode = null
      this.aclDegraded = false
      this.loaded = true
      return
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
        return
      }
      this.loadFailureCode = 'store_unreadable'
      this.loaded = true
      console.warn('[outbound-webhooks] Failed to read outbound-webhooks.json:', error)
      return
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      this.loadFailureCode = 'store_corrupt'
      this.loaded = true
      console.warn('[outbound-webhooks] Failed to parse outbound-webhooks.json:', error)
      return
    }
    const validated = PersistedStoreSchema.safeParse(parsedJson)
    if (!validated.success) {
      this.loadFailureCode = 'store_invalid_schema'
      this.loaded = true
      console.warn(
        '[outbound-webhooks] Invalid outbound-webhooks.json schema:',
        validated.error.issues[0]?.message ?? 'validation_failed'
      )
      return
    }
    const restricted = await verifyExistingSecureFileAsync(this.filePath)
    this.aclDegraded = !restricted
    if (this.aclDegraded) {
      console.warn(
        '[outbound-webhooks] outbound-webhooks.json permissions could not be restricted on load; pausing store'
      )
    }

    const entries = await Promise.all(
      validated.data.subscriptions.map(async (item) => {
        const [url, rawSecret] = await Promise.all([
          this.unsealField(item.url),
          this.unsealField(item.secret)
        ])
        const secret = rawSecret && isValidWebhookSecretFormat(rawSecret) ? rawSecret : null
        return { item, url, secret }
      })
    )
    const nextSnapshot = new Map<string, CommittedWebhookRecord>()
    let nextGen = this.generationCounter
    for (const { item, url, secret } of entries) {
      nextGen += 1
      nextSnapshot.set(item.id, {
        id: item.id,
        name: item.name,
        urlDisplay: item.urlDisplay,
        url,
        secret,
        rawUrlField: { ...item.url },
        rawSecretField: { ...item.secret },
        events: [...new Set(item.events)],
        filters: normalizeOutboundWebhookFilters(item.filters),
        enabled: item.enabled,
        revoked: item.revoked,
        createdByDeviceId: item.createdByDeviceId,
        operationId: item.operationId,
        operationFingerprint: item.operationFingerprint,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        generation: nextGen
      })
    }
    this.generationCounter = nextGen
    this.snapshot = nextSnapshot
    this.loadFailureCode = null
    this.loaded = true
  }

  /** Retries unsealing any records whose credentials were unavailable on load (e.g. after keychain unlock). */
  async retryUnsealMissing(ids?: readonly string[]): Promise<void> {
    if (!this.loaded || this.loadFailureCode !== null) {
      return
    }
    const targets = (
      ids ? ids.map((id) => this.snapshot.get(id)) : [...this.snapshot.values()]
    ).filter(
      (record): record is CommittedWebhookRecord =>
        record !== undefined && (record.url === null || record.secret === null)
    )
    if (targets.length === 0) {
      return
    }
    const results = await Promise.all(
      targets.map(async (record) => {
        const [url, rawSecret] = await Promise.all([
          record.url !== null ? Promise.resolve(record.url) : this.unsealField(record.rawUrlField),
          record.secret !== null
            ? Promise.resolve(record.secret)
            : this.unsealField(record.rawSecretField)
        ])
        const secret = rawSecret && isValidWebhookSecretFormat(rawSecret) ? rawSecret : null
        return { record, url, secret }
      })
    )
    let nextSnapshot: Map<string, CommittedWebhookRecord> | null = null
    for (const { record, url, secret } of results) {
      const live = this.snapshot.get(record.id)
      if (
        !live ||
        live.rawUrlField.kind !== record.rawUrlField.kind ||
        live.rawUrlField.value !== record.rawUrlField.value ||
        live.rawSecretField.kind !== record.rawSecretField.kind ||
        live.rawSecretField.value !== record.rawSecretField.value
      ) {
        continue
      }
      const nextUrl = live.url ?? url
      const nextSecret = live.secret ?? secret
      if (nextUrl !== live.url || nextSecret !== live.secret) {
        nextSnapshot ??= new Map(this.snapshot)
        nextSnapshot.set(live.id, { ...live, url: nextUrl, secret: nextSecret })
      }
    }
    if (nextSnapshot) {
      this.snapshot = nextSnapshot
    }
  }

  /** Atomically publishes an immutable snapshot to disk before swapping in-memory state. */
  async commitSnapshot(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    hooks?: {
      beforePublish?: () => Promise<boolean>
      shouldPublish?: () => boolean
      onPublished?: () => void
    }
  ): Promise<boolean> {
    this.assertWritable()
    const apply = (): void => {
      this.snapshot = preserveRecoveredCredentials(nextSnapshot, this.snapshot)
      for (const record of nextSnapshot.values()) {
        if (record.generation > this.generationCounter) {
          this.generationCounter = record.generation
        }
      }
      hooks?.onPublished?.()
    }
    if (!this.filePath) {
      if (hooks?.beforePublish && !(await hooks.beforePublish())) {
        return false
      }
      if (hooks?.shouldPublish && !hooks.shouldPublish()) {
        return false
      }
      apply()
      return true
    }

    const payload: PersistedStoreFile = PersistedStoreSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      subscriptions: [...nextSnapshot.values()].map((record) => ({
        id: record.id,
        name: record.name,
        urlDisplay: record.urlDisplay,
        url: { ...record.rawUrlField },
        secret: { ...record.rawSecretField },
        events: [...record.events],
        filters: { ...record.filters },
        enabled: record.enabled,
        revoked: record.revoked,
        createdByDeviceId: record.createdByDeviceId,
        operationId: record.operationId,
        operationFingerprint: record.operationFingerprint,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt
      }))
    })

    let published = false
    try {
      const restricted = await writeSecureFileAsync(
        this.filePath,
        JSON.stringify(payload, null, 2),
        {
          durable: 'compatible',
          beforePublish: hooks?.beforePublish,
          shouldPublish: hooks?.shouldPublish,
          onPublished: () => {
            published = true
            apply()
          }
        }
      )
      if (!published) {
        return false
      }
      if (!restricted) {
        this.aclDegraded = true
        console.warn(
          '[outbound-webhooks] Published outbound-webhooks.json without restricted permissions; pausing store'
        )
      }
      return true
    } catch (error) {
      if (published) {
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

import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type {
  OutboundAgentEventType,
  OutboundWebhookDiagnostics,
  OutboundWebhookFilters,
  OutboundWebhookPausedReason,
  OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import { getSecretStore, hasSecretStore } from '#shared/secure-storage/secret-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath
} from '../../../orca-profiles/profile-storage-paths'
import { maskWebhookUrl } from './outbound-webhook-url-guard'

const STORE_FILENAME = 'outbound-webhooks.json'
const SCHEMA_VERSION = 1

type StoredField = { kind: 'sealed'; value: string } | { kind: 'plaintext'; value: string }

type PersistedSubscriptionRecord = {
  id: string
  name: string | null
  urlDisplay: string
  url: StoredField
  secret: StoredField
  events: OutboundAgentEventType[]
  filters: OutboundWebhookFilters
  enabled: boolean
  pausedReason: OutboundWebhookPausedReason | null
  createdByDeviceId: string | null
  operationId: string | null
  createdAt: number
  updatedAt: number
  diagnostics: OutboundWebhookDiagnostics
}

type PersistedStoreFile = {
  schemaVersion: 1
  subscriptions: PersistedSubscriptionRecord[]
}

export type LiveOutboundWebhookRecord = {
  id: string
  name: string | null
  urlDisplay: string
  /** Null when the sealed record could not be unsealed on startup; raw ciphertext is preserved on disk. */
  url: string | null
  secret: string | null
  rawUrlField: StoredField
  rawSecretField: StoredField
  events: OutboundAgentEventType[]
  filters: OutboundWebhookFilters
  enabled: boolean
  pausedReason: OutboundWebhookPausedReason | null
  createdByDeviceId: string | null
  operationId: string | null
  createdAt: number
  updatedAt: number
  diagnostics: OutboundWebhookDiagnostics
  generation: number
}

export type OutboundWebhookStoreOptions = {
  userDataPath: string
  allowPlaintext?: boolean
}

export function cloneOutboundWebhookRecord(
  record: LiveOutboundWebhookRecord
): LiveOutboundWebhookRecord {
  return {
    ...record,
    rawUrlField: { ...record.rawUrlField },
    rawSecretField: { ...record.rawSecretField },
    events: [...record.events],
    filters: { ...record.filters },
    diagnostics: { ...record.diagnostics }
  }
}

function plaintextAllowed(options: OutboundWebhookStoreOptions): boolean {
  return (
    options.allowPlaintext === true || process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT === '1'
  )
}

function sealValue(plain: string, options: OutboundWebhookStoreOptions): StoredField {
  if (hasSecretStore()) {
    const store = getSecretStore()
    if (store.isEncryptionAvailable()) {
      const cipher = store.encryptString(plain)
      return { kind: 'sealed', value: cipher.toString('base64') }
    }
  }
  if (plaintextAllowed(options)) {
    return { kind: 'plaintext', value: plain }
  }
  throw new Error(
    'secret_storage_unavailable: Host secret sealing is unavailable; configure Orca host secret storage or opt in explicitly with ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT=1'
  )
}

function unsealValue(field: StoredField): string | null {
  if (field.kind === 'plaintext') {
    return field.value
  }
  if (!hasSecretStore()) {
    return null
  }
  try {
    const store = getSecretStore()
    if (!store.isEncryptionAvailable()) {
      return null
    }
    return store.decryptString(Buffer.from(field.value, 'base64'))
  } catch {
    return null
  }
}

export function toOutboundWebhookView(record: LiveOutboundWebhookRecord): OutboundWebhookView {
  return {
    id: record.id,
    name: record.name,
    urlDisplay: record.urlDisplay,
    events: [...record.events],
    filters: { ...record.filters },
    enabled: record.enabled,
    pausedReason: record.pausedReason,
    createdByDeviceId: record.createdByDeviceId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    diagnostics: { ...record.diagnostics }
  }
}

function isPersistedStoreFile(value: unknown): value is PersistedStoreFile {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    value.schemaVersion === SCHEMA_VERSION &&
    'subscriptions' in value &&
    Array.isArray(value.subscriptions)
  )
}

/** Resolves the active profile directory from orca-profile-index.json so profiles never share webhook subscriptions. */
async function resolveProfileScopedStorePath(userDataPath: string): Promise<string> {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  try {
    const raw = await readFile(indexPath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'activeProfileId' in parsed &&
      typeof parsed.activeProfileId === 'string' &&
      parsed.activeProfileId.trim().length > 0 &&
      !/[/\\]/.test(parsed.activeProfileId) &&
      parsed.activeProfileId !== '.' &&
      parsed.activeProfileId !== '..'
    ) {
      return join(getOrcaProfileDirectory(parsed.activeProfileId, userDataPath), STORE_FILENAME)
    }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      throw new Error(
        `profile_index_unreadable: Could not resolve active profile directory (${errorMessage(error)})`
      )
    }
  }
  return join(userDataPath, STORE_FILENAME)
}

async function writeOwnerOnlyAtomic(filePath: string, contents: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await chmod(dir, 0o700).catch(() => {})
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, contents, { encoding: 'utf-8', mode: 0o600 })
    if (process.platform !== 'win32') {
      await chmod(tmpPath, 0o600)
    }
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

export class OutboundWebhookStore {
  private filePath: string
  private readonly records = new Map<string, LiveOutboundWebhookRecord>()
  private persistChain: Promise<void> = Promise.resolve()
  /** Set when an existing store file failed to read/parse; blocks mutations so we never overwrite unrecovered state. */
  private loadFailureReason: string | null = null

  constructor(private readonly options: OutboundWebhookStoreOptions) {
    this.filePath = join(options.userDataPath, STORE_FILENAME)
  }

  async load(): Promise<void> {
    this.records.clear()
    this.loadFailureReason = null
    try {
      this.filePath = await resolveProfileScopedStorePath(this.options.userDataPath)
    } catch (error) {
      this.loadFailureReason = errorMessage(error)
      console.warn('[outbound-webhooks] Failed to resolve active profile store path:', error)
      return
    }
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf-8')
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') {
        return
      }
      this.loadFailureReason = `store_unreadable: ${errorMessage(error)}`
      console.warn('[outbound-webhooks] Failed to read outbound-webhooks.json:', error)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      this.loadFailureReason = `store_corrupt: ${errorMessage(error)}`
      console.warn('[outbound-webhooks] Failed to parse outbound-webhooks.json:', error)
      return
    }
    if (!isPersistedStoreFile(parsed)) {
      this.loadFailureReason = 'store_invalid_schema: Unsupported outbound-webhooks.json format'
      console.warn('[outbound-webhooks] Unsupported outbound-webhooks.json schema')
      return
    }
    for (const item of parsed.subscriptions) {
      const url = unsealValue(item.url)
      const secret = unsealValue(item.secret)
      const unreadable = url === null || secret === null
      // Clear stale secret_unreadable pause once both credentials decrypt again (never clear device_revoked).
      const pausedReason = unreadable
        ? 'secret_unreadable'
        : item.pausedReason === 'secret_unreadable'
          ? null
          : (item.pausedReason ?? null)
      this.records.set(item.id, {
        id: item.id,
        name: item.name ?? null,
        urlDisplay: item.urlDisplay || (url ? maskWebhookUrl(url) : '<sealed-url>'),
        url,
        secret,
        rawUrlField: item.url,
        rawSecretField: item.secret,
        events: [...item.events],
        filters: { ...item.filters },
        enabled: unreadable ? false : Boolean(item.enabled),
        pausedReason,
        createdByDeviceId: item.createdByDeviceId ?? null,
        operationId: item.operationId ?? null,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        diagnostics: {
          lastDeliveryAt: item.diagnostics?.lastDeliveryAt ?? null,
          lastStatus: item.diagnostics?.lastStatus ?? null,
          lastError: item.diagnostics?.lastError ?? null,
          consecutiveFailures: item.diagnostics?.consecutiveFailures ?? 0,
          droppedCount: item.diagnostics?.droppedCount ?? 0
        },
        generation: 1
      })
    }
  }

  private assertWritable(): void {
    if (this.loadFailureReason !== null) {
      throw new Error(
        `Outbound webhook store is read-only after load failure (${this.loadFailureReason}); fix or remove ${this.filePath} before modifying subscriptions`
      )
    }
  }

  list(): LiveOutboundWebhookRecord[] {
    return [...this.records.values()].map(cloneOutboundWebhookRecord)
  }

  get(id: string): LiveOutboundWebhookRecord | undefined {
    const record = this.records.get(id)
    return record ? cloneOutboundWebhookRecord(record) : undefined
  }

  /** Internal live accessor for delivery diagnostics updates that do not alter subscription config. */
  getLive(id: string): LiveOutboundWebhookRecord | undefined {
    return this.records.get(id)
  }

  findByOperationId(operationId: string): LiveOutboundWebhookRecord | undefined {
    for (const record of this.records.values()) {
      if (record.operationId === operationId) {
        return cloneOutboundWebhookRecord(record)
      }
    }
    return undefined
  }

  sealCredentials(
    url: string,
    secret: string
  ): {
    urlDisplay: string
    rawUrlField: StoredField
    rawSecretField: StoredField
  } {
    return {
      urlDisplay: maskWebhookUrl(url),
      rawUrlField: sealValue(url, this.options),
      rawSecretField: sealValue(secret, this.options)
    }
  }

  sealSecret(secret: string): StoredField {
    return sealValue(secret, this.options)
  }

  async set(record: LiveOutboundWebhookRecord): Promise<void> {
    this.assertWritable()
    const previous = this.records.get(record.id)
    this.records.set(record.id, cloneOutboundWebhookRecord(record))
    try {
      await this.persist()
    } catch (error) {
      if (previous) {
        this.records.set(record.id, previous)
      } else {
        this.records.delete(record.id)
      }
      throw error
    }
  }

  async delete(id: string): Promise<boolean> {
    this.assertWritable()
    const previous = this.records.get(id)
    if (!previous) {
      return false
    }
    this.records.delete(id)
    try {
      await this.persist()
    } catch (error) {
      this.records.set(id, previous)
      throw error
    }
    return true
  }

  persist(): Promise<void> {
    this.assertWritable()
    const run = async (): Promise<void> => {
      const payload: PersistedStoreFile = {
        schemaVersion: SCHEMA_VERSION,
        subscriptions: [...this.records.values()].map((record) => ({
          id: record.id,
          name: record.name,
          urlDisplay: record.urlDisplay,
          url: record.rawUrlField,
          secret: record.rawSecretField,
          events: [...record.events],
          filters: { ...record.filters },
          enabled: record.enabled,
          pausedReason: record.pausedReason,
          createdByDeviceId: record.createdByDeviceId,
          operationId: record.operationId,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          diagnostics: { ...record.diagnostics }
        }))
      }
      await writeOwnerOnlyAtomic(this.filePath, JSON.stringify(payload, null, 2))
    }
    const next = this.persistChain.then(run, run)
    this.persistChain = next.catch(() => {})
    return next
  }
}

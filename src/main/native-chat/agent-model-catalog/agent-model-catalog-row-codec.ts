import { promisify } from 'node:util'
import { zstdCompress, zstdDecompress } from 'node:zlib'
import type { KeyedJsonRow } from '../../sqlite/row-cache/keyed-json-row-cache'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  agentModelCatalogEntry,
  type AgentModelCatalogConfiguredDefault,
  type AgentModelCatalogEntry,
  type AgentModelCatalogListing
} from './agent-model-catalog-entry'
import { serializedAgentModelCatalogListing } from './agent-model-catalog-listing-key'
import { configuredDeclarationModels } from './agent-model-catalog-models'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import { isStructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { asPlainRecord } from '#shared/validation/plain-record'

const compressZstd = promisify(zstdCompress)
const decompressZstd = promisify(zstdDecompress)

const ZSTD_ROW_PREFIX = 'z1:'
const MIN_COMPRESS_BYTES = 512
// Far above real rows (probe output may reach 8 MiB): a plain multi-MiB row costs a 10+ ms
// synchronous SQLite write per save. Rows above it stay plain JSON so they can still be read.
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024

export function needsCatalogRowCompression(raw: string): boolean {
  return (
    !raw.startsWith(ZSTD_ROW_PREFIX) &&
    raw.length >= MIN_COMPRESS_BYTES &&
    Buffer.byteLength(raw, 'utf8') <= MAX_DECOMPRESSED_BYTES
  )
}

export async function encodeCatalogRowJson(json: string): Promise<string> {
  if (json.length < MIN_COMPRESS_BYTES) {
    return json
  }
  const bytes = Buffer.from(json, 'utf8')
  if (bytes.length > MAX_DECOMPRESSED_BYTES) {
    return json
  }
  const compressed = await compressZstd(bytes)
  const encoded = `${ZSTD_ROW_PREFIX}${compressed.toString('base64')}`
  return encoded.length < json.length ? encoded : json
}

export async function decodeCatalogRowJson(raw: string): Promise<string> {
  if (!raw.startsWith(ZSTD_ROW_PREFIX)) {
    return raw
  }
  const inflated = await decompressZstd(Buffer.from(raw.slice(ZSTD_ROW_PREFIX.length), 'base64'), {
    maxOutputLength: MAX_DECOMPRESSED_BYTES
  })
  return inflated.toString('utf8')
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function parseChoice(value: unknown): AgentSessionOptionChoice | null {
  const row = asPlainRecord(value)
  const choice = text(row?.value)
  const label = text(row?.label)
  if (!choice || !label) {
    return null
  }
  const description = text(row?.description)
  return { value: choice, label, ...(description ? { description } : {}) }
}

function parseModel(value: unknown): AgentSessionModelOption | null {
  const row = asPlainRecord(value)
  const id = text(row?.id)
  const label = text(row?.label)
  if (!row || !id || !label || !Array.isArray(row.efforts)) {
    return null
  }
  const efforts = row.efforts.map(parseChoice)
  if (efforts.some((effort) => effort === null)) {
    return null
  }
  const serviceTiers = Array.isArray(row.serviceTiers)
    ? row.serviceTiers
        .map(parseChoice)
        .filter((tier): tier is AgentSessionOptionChoice => tier !== null)
    : undefined
  const contextWindows = Array.isArray(row.contextWindows)
    ? row.contextWindows
        .map(parseChoice)
        .filter((choice): choice is AgentSessionOptionChoice => choice !== null)
    : undefined
  const description = text(row.description)
  const defaultEffort = text(row.defaultEffort)
  const defaultContextWindow = text(row.defaultContextWindow)
  const resolvedModel = text(row.resolvedModel)
  return {
    id,
    label,
    ...(resolvedModel ? { resolvedModel } : {}),
    ...(row.effortsKnown === false ? { effortsKnown: false as const } : {}),
    ...(description ? { description } : {}),
    isDefault: row.isDefault === true,
    ...(defaultEffort ? { defaultEffort } : {}),
    efforts: efforts.filter((effort): effort is AgentSessionOptionChoice => effort !== null),
    ...(row.levelVariants === true ? { levelVariants: true as const } : {}),
    ...(row.terminalIgnoresEffort === true ? { terminalIgnoresEffort: true as const } : {}),
    ...(typeof row.supportsFastMode === 'boolean'
      ? { supportsFastMode: row.supportsFastMode }
      : {}),
    ...(typeof row.defaultFastMode === 'boolean' ? { defaultFastMode: row.defaultFastMode } : {}),
    ...(typeof row.supportsAutoMode === 'boolean'
      ? { supportsAutoMode: row.supportsAutoMode }
      : {}),
    ...(serviceTiers ? { serviceTiers } : {}),
    ...(contextWindows?.length ? { contextWindows } : {}),
    ...(defaultContextWindow ? { defaultContextWindow } : {}),
    ...(Array.isArray(row.chatEfforts)
      ? {
          chatEfforts: row.chatEfforts
            .map(parseChoice)
            .filter((choice): choice is AgentSessionOptionChoice => choice !== null)
        }
      : {}),
    ...(row.ultracodeAtAnyLevel === true ? { ultracodeAtAnyLevel: true as const } : {})
  }
}

function parseListing(
  value: unknown,
  pool: AgentModelCatalogInternPool
): AgentModelCatalogListing | null {
  const row = asPlainRecord(value)
  if (
    !row ||
    (row.origin !== 'live-session' && row.origin !== 'probe') ||
    typeof row.at !== 'number' ||
    !Array.isArray(row.models) ||
    row.models.length === 0
  ) {
    return null
  }
  const models = row.models.map(parseModel)
  if (models.some((model) => model === null)) {
    return null
  }
  const support = asPlainRecord(row.fastModeSupport)
  const supported = support?.supported
  const supportReason = text(support?.reason)
  return {
    models: pool.internModelList(
      models.filter((model): model is AgentSessionModelOption => model !== null)
    ),
    ...(typeof supported === 'boolean'
      ? {
          fastModeSupport: {
            supported,
            ...(supportReason ? { reason: supportReason } : {})
          }
        }
      : {}),
    origin: row.origin,
    at: row.at,
    ...(typeof row.listedAt === 'number' ? { listedAt: row.listedAt } : {}),
    ...(row.listsEveryModel === true ? { listsEveryModel: true } : {}),
    ...(typeof row.complete === 'boolean' ? { complete: row.complete } : {})
  }
}

function parsePersistedConfigured(value: unknown): AgentModelCatalogConfiguredDefault | null {
  const configured = asPlainRecord(value)
  const modelId = text(configured?.modelId)
  if (!configured || !modelId || typeof configured.at !== 'number') {
    return null
  }
  const effort = text(configured.effort)
  const sameModelIds = Array.isArray(configured.sameModelIds)
    ? configured.sameModelIds.filter((id): id is string => typeof id === 'string')
    : []
  return {
    modelId,
    ...(sameModelIds.length > 0 ? { sameModelIds } : {}),
    ...(effort ? { effort } : {}),
    ...(configured.fromDiscovery === true ? { fromDiscovery: true } : {}),
    ...(typeof configured.inputStamp === 'string' ? { inputStamp: configured.inputStamp } : {}),
    at: configured.at
  }
}

/** Reject incompatible rows rather than trusting persisted schema shapes. */
export function parseCatalogEntry(
  value: unknown,
  pool: AgentModelCatalogInternPool
): AgentModelCatalogEntry | null {
  const row = asPlainRecord(value)
  if (!row || !isStructuredAgentId(row.agent) || typeof row.fingerprint !== 'string') {
    return null
  }
  const inputStamp = typeof row.inputStamp === 'string' ? row.inputStamp : undefined
  const verifiedAt = typeof row.verifiedAt === 'number' ? row.verifiedAt : undefined
  const unavailable = row.unavailable === true ? true : undefined
  const configured = parsePersistedConfigured(row.configured)
  const independent = row.agent === 'claude' || row.agent === 'codex'
  const rawDiscovered = parseListing(row.discovered, pool)
  const discovered = independent ? (rawDiscovered ?? parseListing(row.live, pool)) : rawDiscovered
  const restoredConfigured = independent && discovered?.complete !== true ? null : configured
  const restoredDiscovered =
    independent && discovered && restoredConfigured
      ? {
          ...discovered,
          models: configuredDeclarationModels(discovered.models, restoredConfigured)
        }
      : discovered
  const entry = agentModelCatalogEntry(
    row.agent,
    row.fingerprint,
    restoredDiscovered,
    independent ? null : parseListing(row.live, pool),
    restoredConfigured,
    inputStamp,
    unavailable,
    verifiedAt
  )
  const retention = asPlainRecord(row.hermesRetention)
  if (
    entry?.agent === 'hermes' &&
    discovered &&
    !inputStamp &&
    verifiedAt === undefined &&
    typeof retention?.stamp === 'string' &&
    typeof retention.at === 'number' &&
    Number.isFinite(retention.at) &&
    retention.at <= entry.fetchedAt
  ) {
    entry.hermesRetention = {
      stamp: retention.stamp,
      at: retention.at,
      restored: true,
      ...(retention.recovery === true && { recovery: true }),
      ...(Array.isArray(retention.added) &&
        retention.added.every((id) => typeof id === 'string') && { added: retention.added })
    }
  }
  const fallback = asPlainRecord(row.startupFallback)
  if (
    entry?.agent === 'dsh' &&
    fallback &&
    inputStamp &&
    verifiedAt === undefined &&
    discovered &&
    discovered.complete !== false
  ) {
    entry.startupFallback = {
      ...(typeof fallback.retryAt === 'number' && { retryAt: fallback.retryAt }),
      ...(fallback.restarted === true && { restarted: true })
    }
  }
  return entry ? { ...entry, models: pool.internModelList(entry.models) } : null
}

// Persist source listings/default facts; derive the merged view on load.
function persistedEntry(entry: AgentModelCatalogEntry): unknown {
  return {
    agent: entry.agent,
    fingerprint: entry.fingerprint,
    discovered: serializedAgentModelCatalogListing(entry.discovered),
    live: serializedAgentModelCatalogListing(entry.live),
    ...(entry.configured ? { configured: entry.configured } : {}),
    ...(entry.inputStamp !== undefined ? { inputStamp: entry.inputStamp } : {}),
    ...(entry.verifiedAt !== undefined ? { verifiedAt: entry.verifiedAt } : {}),
    ...(entry.hermesRetention && { hermesRetention: entry.hermesRetention }),
    ...(entry.startupFallback &&
      entry.verifiedAt === undefined && { startupFallback: entry.startupFallback }),
    ...(entry.unavailable ? { unavailable: true } : {})
  }
}

export function catalogRowKey(
  entry: Pick<AgentModelCatalogEntry, 'agent' | 'fingerprint'>
): string {
  return `${entry.agent}\u0000${entry.fingerprint}`
}

export async function encodeCatalogRow(entry: AgentModelCatalogEntry): Promise<KeyedJsonRow> {
  return {
    key: catalogRowKey(entry),
    json: await encodeCatalogRowJson(JSON.stringify(persistedEntry(entry)))
  }
}

/** Entries of an older build's file; bytes it cannot use (corrupt, other version) reject it. */
export function parseLegacyCatalogEntries(
  rawText: string,
  schemaVersion: number
): AgentModelCatalogEntry[] | null {
  const root = asPlainRecord(JSON.parse(rawText))
  if (!root || root.version !== schemaVersion || !Array.isArray(root.entries)) {
    return null
  }
  const pool = new AgentModelCatalogInternPool()
  return root.entries
    .map((value) => parseCatalogEntry(value, pool))
    .filter((entry): entry is AgentModelCatalogEntry => entry !== null)
}

import { promisify } from 'node:util'
import { zstdCompress, zstdDecompress } from 'node:zlib'
import type { KeyedJsonRow } from '../../sqlite/row-cache/keyed-json-row-cache'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  agentModelCatalogEntry,
  serializedAgentModelCatalogListing,
  type AgentModelCatalogConfiguredDefault,
  type AgentModelCatalogEntry,
  type AgentModelCatalogListing
} from './agent-model-catalog-entry'
import { configuredDeclarationModels } from './agent-model-catalog-models'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import { isStructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  isAgentSessionInteractionMode,
  isOpenCodeMode
} from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'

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

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function parseChoice(value: unknown): AgentSessionOptionChoice | null {
  const row = asRecord(value)
  const choice = text(row?.value)
  const label = text(row?.label)
  if (!choice || !label) {
    return null
  }
  const description = text(row?.description)
  return { value: choice, label, ...(description ? { description } : {}) }
}

function parseModel(value: unknown): AgentSessionModelOption | null {
  const row = asRecord(value)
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
  const description = text(row.description)
  const defaultEffort = text(row.defaultEffort)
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
    ...(typeof row.supportsFastMode === 'boolean'
      ? { supportsFastMode: row.supportsFastMode }
      : {}),
    ...(typeof row.defaultFastMode === 'boolean' ? { defaultFastMode: row.defaultFastMode } : {}),
    ...(typeof row.supportsAutoMode === 'boolean'
      ? { supportsAutoMode: row.supportsAutoMode }
      : {}),
    ...(serviceTiers ? { serviceTiers } : {}),
    ...(Array.isArray(row.chatEfforts)
      ? {
          chatEfforts: row.chatEfforts
            .map(parseChoice)
            .filter((choice): choice is AgentSessionOptionChoice => choice !== null)
        }
      : {})
  }
}

function parseListing(
  value: unknown,
  pool: AgentModelCatalogInternPool
): AgentModelCatalogListing | null {
  const row = asRecord(value)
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
  const menu = asRecord(row.openCodeAgents)
  const rawCurrentValue = text(menu?.currentValue)
  const currentValue =
    rawCurrentValue &&
    (isAgentSessionInteractionMode(rawCurrentValue) || isOpenCodeMode(rawCurrentValue))
      ? rawCurrentValue
      : undefined
  const currentLabel = !currentValue ? text(menu?.currentLabel)?.slice(0, 128) : undefined
  const choices = Array.isArray(menu?.choices)
    ? menu.choices
        .map(parseChoice)
        .filter(
          (choice): choice is AgentSessionOptionChoice =>
            choice !== null &&
            (isAgentSessionInteractionMode(choice.value) || isOpenCodeMode(choice.value))
        )
    : []
  const support = asRecord(row.fastModeSupport)
  const supported = support?.supported
  const supportReason = text(support?.reason)
  return {
    ...(choices.length
      ? {
          openCodeAgents: {
            ...(currentValue ? { currentValue } : {}),
            ...(!currentValue && currentLabel ? { currentLabel } : {}),
            choices
          }
        }
      : {}),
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
    ...(typeof row.complete === 'boolean' ? { complete: row.complete } : {})
  }
}

function parsePersistedConfigured(value: unknown): AgentModelCatalogConfiguredDefault | null {
  const configured = asRecord(value)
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
    at: configured.at
  }
}

/** Reject incompatible rows rather than trusting persisted schema shapes. */
export function parseCatalogEntry(
  value: unknown,
  pool: AgentModelCatalogInternPool
): AgentModelCatalogEntry | null {
  const row = asRecord(value)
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
    ...(entry.unavailable ? { unavailable: true } : {})
  }
}

export function catalogRowKey(
  entry: Pick<AgentModelCatalogEntry, 'agent' | 'fingerprint'>
): string {
  return `${entry.agent}\u0000${entry.fingerprint}`
}

export function catalogRow(entry: AgentModelCatalogEntry): KeyedJsonRow {
  return { key: catalogRowKey(entry), json: JSON.stringify(persistedEntry(entry)) }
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
  const root = asRecord(JSON.parse(rawText))
  if (!root || root.version !== schemaVersion || !Array.isArray(root.entries)) {
    return null
  }
  const pool = new AgentModelCatalogInternPool()
  return root.entries
    .map((value) => parseCatalogEntry(value, pool))
    .filter((entry): entry is AgentModelCatalogEntry => entry !== null)
}

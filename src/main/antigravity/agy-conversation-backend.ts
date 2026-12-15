import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  AcpConversationBackend,
  AcpConversationBackendLaunch,
  AcpConversationBackendReplacementDetail,
  AcpConversationBackendReplacementReason
} from '../acp/launch/acp-launch-contract'
import { isAntigravityPlaceholderModel } from '../acp/acp-dialects/antigravity-executor-error'
import { ANTIGRAVITY_MODEL_VARIANT_FAMILIES } from '../acp/acp-dialects/antigravity-model-families'
import { acpCurrentModelAndEffort } from '../acp/options/acp-model-menu'
import {
  acpConcreteModelId,
  groupedSelectorVariants
} from '../acp/options/acp-option-write-resolution'
import {
  acpEffortOption,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from '../acp/options/acp-select-choices'
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  parseAntigravityLevelModelId
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { savedChatAuthOverridesAgyHost } from './antigravity-chat-route'

const MAX_CURSOR_LENGTH = 4096
const MAX_MCP_NAME_HASHES = 200
const MCP_NAME_HASH_RE = /^[0-9a-f]{12}$/
const MCP_DIGEST_RE = /^[0-9a-f]{16}$/

const cursorSchema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    auth: z.enum(['agy-login', 'gemini-api-key', 'agent-platform']),
    model: z.string().min(1).max(256).optional(),
    mcp: z
      .union([
        z.array(z.string().regex(MCP_NAME_HASH_RE)).max(MAX_MCP_NAME_HASHES),
        z.string().regex(MCP_DIGEST_RE)
      ])
      .optional()
  })
)

type RecordedMcpState = readonly string[] | string

function hashMcpServerName(name: string): string {
  return createHash('sha256').update(name).digest('hex').slice(0, 12)
}

function digestMcpNameHashes(sortedHashes: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(sortedHashes)).digest('hex').slice(0, 16)
}

function launchMcpNameHashes(
  launch: Pick<AcpConversationBackendLaunch, 'mcpServers' | 'orcaMcpServerNames'>
): string[] {
  const names =
    launch.orcaMcpServerNames !== undefined
      ? launch.orcaMcpServerNames
      : (launch.mcpServers ?? []).map((server) => server.name)
  return [...new Set(names.map(hashMcpServerName))].sort()
}

function encodeMcpState(sortedHashes: readonly string[]): RecordedMcpState {
  return sortedHashes.length > MAX_MCP_NAME_HASHES
    ? digestMcpNameHashes(sortedHashes)
    : [...sortedHashes]
}

function recordedMcpForLaunch(
  launch: Pick<AcpConversationBackendLaunch, 'mcpServers' | 'orcaMcpServerNames'>,
  recordedMcp: RecordedMcpState | undefined
): RecordedMcpState {
  const currentHashes = launchMcpNameHashes(launch)
  if (recordedMcp !== undefined) {
    if (Array.isArray(recordedMcp)) {
      return encodeMcpState([...new Set([...recordedMcp, ...currentHashes])].sort())
    }
    return encodeMcpState(currentHashes)
  }
  return encodeMcpState(currentHashes)
}

export function readAgyConversationBackend(cursor: string | undefined) {
  if (!cursor || cursor.length > MAX_CURSOR_LENGTH) {
    return undefined
  }
  try {
    return cursorSchema.safeParse(JSON.parse(cursor)).data
  } catch {
    return undefined
  }
}

function authRoute({ antigravityChatAuth }: AcpConversationBackendLaunch) {
  return savedChatAuthOverridesAgyHost(antigravityChatAuth)
    ? antigravityChatAuth.method
    : 'agy-login'
}

const AGY_INVALID_MODEL = {
  invalidOptionValue: (key: string, value: string) =>
    key === 'model' && isAntigravityPlaceholderModel(value) ? value : undefined
}
const AGY_MODEL_DIALECT = {
  ...AGY_INVALID_MODEL,
  modelVariantFamilies: ANTIGRAVITY_MODEL_VARIANT_FAMILIES
}

type AgyResponse = Parameters<AcpConversationBackend['record']>[1]
type ResumeInventory = {
  concrete: Set<string>
  expanded: Set<string>
  current?: string
  startup?: string | null
}
const inventoryCache = new WeakMap<object, { c: unknown; m: unknown; v: ResumeInventory }>()

function resumeModelInventory(response: AgyResponse): ResumeInventory {
  const cached = inventoryCache.get(response)
  if (cached && cached.c === response.configOptions && cached.m === response.models) {
    return cached.v
  }
  const configOptions = response.configOptions ?? []
  const models = response.models ?? null
  const option = acpSelectByCategory(configOptions, 'model')
  const concrete = new Set<string>()
  const expanded = new Set<string>()
  if (!option) {
    models?.availableModels.forEach(({ modelId }) => concrete.add(modelId))
  } else {
    const choices = acpSelectChoices(option)
    const cfg = new Set(choices.map(({ value }) => value))
    const effortOpt = acpEffortOption(configOptions)
    const available = models?.availableModels ?? []
    if (cfg.size > 0 && available.length > 0) {
      const avail = new Set(available.map(({ modelId }) => modelId))
      const efforts = new Set<string>([
        ...ANTIGRAVITY_EFFORT_LEVELS,
        ...(effortOpt ? acpSelectChoices(effortOpt).map(({ value }) => value) : []),
        ...(effortOpt?.currentValue ? [effortOpt.currentValue] : [])
      ])
      for (const { modelId } of available) {
        for (const sep of [':', '-'] as const) {
          for (let i = modelId.indexOf(sep, 1); i > 0; i = modelId.indexOf(sep, i + 1)) {
            const fam = modelId.slice(0, i)
            if (
              cfg.has(fam) &&
              (sep === ':' || !avail.has(fam)) &&
              efforts.has(modelId.slice(i + 1))
            ) {
              concrete.add(modelId)
              expanded.add(fam)
            }
          }
        }
      }
      const selectors = new Set<string>()
      cfg.forEach((id) => (avail.has(id) ? concrete.add(id) : selectors.add(id)))
      if (selectors.size > 0) {
        for (const [sel, variants] of groupedSelectorVariants(selectors, choices, available)) {
          if (variants.size > 0) {
            expanded.add(sel)
            variants.forEach((v) => concrete.add(v.modelId))
          }
        }
      }
    }
    cfg.forEach((id) => (!effortOpt || !expanded.has(id)) && concrete.add(id))
  }
  const v = { concrete, expanded, current: option ? option.currentValue : models?.currentModelId }
  inventoryCache.set(response, { c: response.configOptions, m: response.models, v })
  return v
}

function resolveOfferedModel(model: string, inv: ResumeInventory, response: AgyResponse) {
  if (inv.expanded.has(model) && inv.current === model) {
    inv.startup = inv.startup !== undefined ? inv.startup : (startupModel(response, true) ?? null)
    return inv.startup && inv.concrete.has(inv.startup) ? inv.startup : undefined
  }
  return inv.concrete.has(model) ? model : undefined
}

function startupModel(response: AgyResponse, splitMatching = false): string | undefined {
  const cfg = response.configOptions ?? []
  const models = response.models ?? null
  const { model, effort } = acpCurrentModelAndEffort(AGY_INVALID_MODEL, cfg, models)
  let target = model
  if (model?.includes(':') && effort) {
    const listed = acpListedModels(acpSelectByCategory(cfg, 'model'), models)
    const split = ANTIGRAVITY_MODEL_VARIANT_FAMILIES.splitCurrent(model, listed)
    if (split && split.effort !== effort) {
      return model.endsWith(`:${effort}`) ? validCursorModel(model) : undefined
    }
    target = split && (splitMatching || models?.currentModelId === model) ? split.model : model
  }
  return validCursorModel(acpConcreteModelId(target, effort, models, AGY_MODEL_DIALECT, cfg))
}

type ReplacementDiagnosis = {
  reason: AcpConversationBackendReplacementReason
  detail: AcpConversationBackendReplacementDetail
}

function diagnoseReplacementBeforeResume(
  cursor: string | undefined,
  launch: AcpConversationBackendLaunch
): ReplacementDiagnosis | undefined {
  const recorded = readAgyConversationBackend(cursor)
  if (recorded !== undefined && recorded.auth !== authRoute(launch)) {
    return { reason: 'backend-changed', detail: 'auth-changed' }
  }
  const currentHashes = launchMcpNameHashes(launch)
  const recordedMcp = recorded?.mcp
  if (recordedMcp === undefined) {
    if (cursor != null && cursor !== '' && recorded === undefined) {
      // A present but malformed, oversized, or newer-schema cursor must fail closed.
      return { reason: 'backend-changed', detail: 'unrecognized-cursor' }
    }
    if (launch.botScopedMcp === true) {
      return {
        reason: 'mcp-servers-changed',
        detail: recorded !== undefined ? 'pre-mcp-cursor' : 'cursorless-bot-scope'
      }
    }
    if (recorded !== undefined) {
      // Pre-fix non-bot sessions on a host with absent MCP config cannot hold stale Orca servers.
      return launch.hostMcpConfigAbsent === true && currentHashes.length === 0
        ? undefined
        : { reason: 'mcp-servers-changed', detail: 'pre-mcp-cursor' }
    }
    // Adopted external conversations never had Orca MCP servers attached; adding current ones is additive.
    if (launch.adopted === true) {
      return undefined
    }
    return currentHashes.length > 0
      ? { reason: 'mcp-servers-changed', detail: 'cursorless-with-mcp' }
      : undefined
  }
  if (Array.isArray(recordedMcp)) {
    const currentSet = new Set(currentHashes)
    return recordedMcp.some((hash) => !currentSet.has(hash))
      ? { reason: 'mcp-servers-changed', detail: 'mcp-server-removed' }
      : undefined
  }
  return encodeMcpState(currentHashes) !== recordedMcp
    ? { reason: 'mcp-servers-changed', detail: 'mcp-digest-changed' }
    : undefined
}

function replacementReasonBeforeResume(
  cursor: string | undefined,
  launch: AcpConversationBackendLaunch
): AcpConversationBackendReplacementReason | undefined {
  return diagnoseReplacementBeforeResume(cursor, launch)?.reason
}

function replacementDetailBeforeResume(
  cursor: string | undefined,
  launch: AcpConversationBackendLaunch
): AcpConversationBackendReplacementDetail | undefined {
  return diagnoseReplacementBeforeResume(cursor, launch)?.detail
}

function validCursorModel(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length <= 256 && !isAntigravityPlaceholderModel(trimmed)
    ? trimmed
    : undefined
}

export const AGY_CONVERSATION_BACKEND: AcpConversationBackend = {
  record: (launch, response, cursor, reattach) => {
    const recorded = readAgyConversationBackend(cursor)
    const startup = startupModel(response)
    const effectiveModel = validCursorModel(reattach?.effectiveModel)
    const recordedModel = validCursorModel(recorded?.model)
    const model = reattach?.kept
      ? effectiveModel && effectiveModel !== startup
        ? effectiveModel
        : (recordedModel ?? effectiveModel ?? startup)
      : (startup ?? recordedModel)
    const mcp = reattach?.kept ? recorded?.mcp : recordedMcpForLaunch(launch, recorded?.mcp)
    return JSON.stringify({
      v: 1,
      auth: recorded?.auth ?? authRoute(launch),
      ...(model ? { model } : {}),
      ...(mcp !== undefined ? { mcp } : {})
    })
  },
  withModel: (cursor, model) => {
    const recorded = readAgyConversationBackend(cursor)
    const valid = validCursorModel(model)
    if (!recorded || !valid || recorded.model === valid) {
      return undefined
    }
    return JSON.stringify({ ...recorded, model: valid })
  },
  recordedModel: (cursor, effort) => {
    const model = validCursorModel(readAgyConversationBackend(cursor)?.model)
    const parsed = model && effort ? parseAntigravityLevelModelId(model) : null
    return parsed ? `${parsed.family}${parsed.separator}${effort}` : model
  },
  replacementReasonBeforeResume,
  replacementDetailBeforeResume,
  movedBeforeResume: (cursor, launch) =>
    replacementReasonBeforeResume(cursor, launch) !== undefined,
  movedAfterResume: (cursor, response) => {
    const model = validCursorModel(readAgyConversationBackend(cursor)?.model)
    const inv = resumeModelInventory(response)
    const hasAny = inv.concrete.size > 0 || inv.expanded.size > 0
    const currentOk = !inv.current || inv.concrete.has(inv.current) || inv.expanded.has(inv.current)
    return Boolean(hasAny && ((model && !resolveOfferedModel(model, inv, response)) || !currentOk))
  },
  offeredResumeModel: (cursor, response) => {
    const model = validCursorModel(readAgyConversationBackend(cursor)?.model)
    return model ? resolveOfferedModel(model, resumeModelInventory(response), response) : undefined
  }
}

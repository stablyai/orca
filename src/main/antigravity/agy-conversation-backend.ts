import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  AcpConversationBackend,
  AcpConversationBackendLaunch,
  AcpConversationBackendReplacementDetail,
  AcpConversationBackendReplacementReason
} from '../acp/launch/acp-launch-contract'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import {
  antigravityFamilyEfforts,
  antigravityListedFamilySelection
} from '../acp/acp-dialects/antigravity-model-families'
import { acpConcreteModelId, acpCurrentModelAndEffort } from '../acp/options/acp-model-menu'
import { groupedSelectorVariants } from '../acp/options/acp-option-write-resolution'
import { acpSelectChoices, acpSelectByCategory } from '../acp/options/acp-select-choices'
import { isAntigravityPlaceholderModel } from '../acp/acp-dialects/antigravity-executor-error'
import { parseAntigravityLevelModelId } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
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

type SessionResponse = Parameters<AcpConversationBackend['record']>[1]

function readSessionModels(response: SessionResponse) {
  const config = response.configOptions ?? []
  const option = acpSelectByCategory(config, 'model')
  const models = response.models ?? null
  const available = models?.availableModels ?? []
  if (!option) {
    const current = models?.currentModelId
    return {
      current,
      concrete: current,
      count: available.length,
      has: (id: string) => available.some((row) => row.modelId === id)
    }
  }

  const current = option.currentValue
  const { model, effort } = acpCurrentModelAndEffort(ANTIGRAVITY_ACP_DIALECT, config, models)
  const resolve = (value: string | undefined, level: string | undefined) =>
    acpConcreteModelId(value, level, models, ANTIGRAVITY_ACP_DIALECT, config)
  const concrete = resolve(model, effort)
  const choices = acpSelectChoices(option)
  const ids = new Set(choices.map((choice) => choice.value))
  if (ids.has(current) && concrete) {
    ids.add(concrete)
  }

  // Only a configured family or grouped selector can offer a concrete provider row.
  function variantLookup() {
    const rows = new Set(available.map((row) => row.modelId))
    const families = antigravityFamilyEfforts(available, null)
    const listed = choices.map(({ value }) => ({
      id: value,
      efforts: families.get(value)?.efforts ?? []
    }))
    const selectors = new Set(
      choices.map((choice) => choice.value).filter((id) => !rows.has(id) && !families.has(id))
    )
    for (const group of groupedSelectorVariants(selectors, choices, available).values()) {
      for (const row of group.values()) {
        ids.add(row.modelId)
      }
    }
    return (id: string) => {
      if (ids.has(id) || !rows.has(id)) {
        return ids.has(id)
      }
      const selection = antigravityListedFamilySelection({ model: id }, listed)
      return selection !== null && resolve(selection.model, selection.effort) === id
    }
  }
  let variant: ReturnType<typeof variantLookup> | undefined
  const has = (id: string) => {
    if (!ids.has(id) && available.length && choices.length) {
      variant ??= variantLookup()
      if (variant(id)) {
        ids.add(id)
      }
    }
    return ids.has(id)
  }
  return { current, concrete, count: choices.length, has }
}

// Movement, restore and recording share the start response, never live option updates.
const sessionModelsByResponse = new WeakMap<
  SessionResponse,
  {
    config: SessionResponse['configOptions']
    models: SessionResponse['models']
    value: ReturnType<typeof readSessionModels>
  }
>()

function sessionModels(response: SessionResponse) {
  const cached = sessionModelsByResponse.get(response)
  const { configOptions: config, models } = response
  if (cached && cached.config === config && cached.models === models) {
    return cached.value
  }
  const value = readSessionModels(response)
  sessionModelsByResponse.set(response, { config, models, value })
  return value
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
    const startupModel = validCursorModel(sessionModels(response).concrete)
    const effectiveModel = validCursorModel(reattach?.effectiveModel)
    const recordedModel = validCursorModel(recorded?.model)
    const model = reattach?.kept
      ? effectiveModel && effectiveModel !== startupModel
        ? effectiveModel
        : (recordedModel ?? effectiveModel ?? startupModel)
      : (startupModel ?? recordedModel)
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
    const { has, current, count } = sessionModels(response)
    return Boolean(count && ((model && !has(model)) || (current && !has(current))))
  },
  offeredResumeModel: (cursor, response) => {
    const model = validCursorModel(readAgyConversationBackend(cursor)?.model)
    if (!model) {
      return undefined
    }
    const { has, current, concrete } = sessionModels(response)
    return has(model) ? (model === current ? (concrete ?? model) : model) : undefined
  }
}

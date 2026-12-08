import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { parseAntigravityLevelModelId } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type {
  AcpConversationBackend,
  AcpConversationBackendLaunch,
  AcpConversationBackendReplacementReason
} from '../acp/launch/acp-launch-contract'
import type { ModelInfo, SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import {
  acpEffortOption,
  acpSelectByCategory,
  acpSelectChoices
} from '../acp/options/acp-select-choices'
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

function modelSelectOption(response: Parameters<AcpConversationBackend['record']>[1]) {
  const option = response.configOptions?.find(({ category }) => category === 'model')
  return option?.type === 'select' ? option : undefined
}

function modelSelectOptionIds(option: ReturnType<typeof modelSelectOption>): string[] {
  if (!option) {
    return []
  }
  return option.options.flatMap((entry) =>
    'options' in entry ? entry.options.map(({ value }) => value) : [entry.value]
  )
}

function resumeModelInventory(response: Parameters<AcpConversationBackend['record']>[1]) {
  const { models } = response
  if (models && models.availableModels.length > 0) {
    return {
      ids: models.availableModels.map(({ modelId }) => modelId),
      current: models.currentModelId
    }
  }
  const option = modelSelectOption(response)
  return { ids: modelSelectOptionIds(option), current: option?.currentValue }
}

function confirmsAgyModelConfig(
  model: string,
  configOptions: readonly SessionConfigOption[],
  available: readonly ModelInfo[],
  acceptGroupedAlias: boolean
): boolean {
  const option = acpSelectByCategory(configOptions, 'model')
  if (!option) {
    return false
  }
  const { currentValue } = option
  const variant = parseAntigravityLevelModelId(model)
  const effort = acpEffortOption(configOptions)?.currentValue
  if (variant && effort !== undefined && effort !== variant.level) {
    return false
  }
  if (currentValue === model) {
    return true
  }
  if (
    !variant ||
    effort !== variant.level ||
    available.some(({ modelId }) => modelId === currentValue)
  ) {
    return false
  }
  if (currentValue === variant.family) {
    return true
  }
  if (!acceptGroupedAlias || variant.separator !== ':') {
    return false
  }
  // agy groups variants by their display names, so an alias must name exactly one family.
  const label = acpSelectChoices(option).find(({ value }) => value === currentValue)?.name
  const matching = available.filter(({ name }) => name.replace(/\s+\([^()]+\)$/, '') === label)
  return (
    matching.some(({ modelId }) => modelId === model) &&
    matching.every(({ modelId }) => {
      const parsed = parseAntigravityLevelModelId(modelId)
      return parsed?.separator === ':' && parsed.family === variant.family
    })
  )
}

function replacementReasonBeforeResume(
  cursor: string | undefined,
  launch: AcpConversationBackendLaunch
): AcpConversationBackendReplacementReason | undefined {
  const recorded = readAgyConversationBackend(cursor)
  if (recorded !== undefined && recorded.auth !== authRoute(launch)) {
    return 'backend-changed'
  }
  const currentHashes = launchMcpNameHashes(launch)
  const recordedMcp = recorded?.mcp
  if (recordedMcp === undefined) {
    // Any pre-fix Orca cursor (recorded without `mcp`) or untracked bot/MCP launch may hold stale
    // un-suffixed MCP servers in agy's conversation DB, even if the current server list is empty.
    return recorded !== undefined || launch.botScopedMcp === true || currentHashes.length > 0
      ? 'mcp-servers-changed'
      : undefined
  }
  if (Array.isArray(recordedMcp)) {
    const currentSet = new Set(currentHashes)
    return recordedMcp.some((hash) => !currentSet.has(hash)) ? 'mcp-servers-changed' : undefined
  }
  return encodeMcpState(currentHashes) !== recordedMcp ? 'mcp-servers-changed' : undefined
}

export const AGY_CONVERSATION_BACKEND: AcpConversationBackend = {
  record: (launch, response, cursor, reattach) => {
    const recorded = readAgyConversationBackend(cursor)
    const option = modelSelectOption(response)
    const startupModel = response.models?.currentModelId || option?.currentValue
    const model = reattach?.kept
      ? reattach.effectiveModel && reattach.effectiveModel !== startupModel
        ? reattach.effectiveModel
        : (recorded?.model ?? reattach.effectiveModel ?? startupModel)
      : startupModel || recorded?.model
    const mcp = reattach?.kept ? recorded?.mcp : recordedMcpForLaunch(launch, recorded?.mcp)
    return JSON.stringify({
      v: 1,
      auth: recorded?.auth ?? authRoute(launch),
      ...(model && model.length <= 256 ? { model } : {}),
      ...(mcp !== undefined ? { mcp } : {})
    })
  },
  withModel: (cursor, model) => {
    const recorded = readAgyConversationBackend(cursor)
    if (!recorded || !model || model.length > 256 || recorded.model === model) {
      return undefined
    }
    return JSON.stringify({ ...recorded, model })
  },
  recordedModel: (cursor, effort) => {
    const model = readAgyConversationBackend(cursor)?.model
    const parsed = model && effort ? parseAntigravityLevelModelId(model) : null
    return parsed ? `${parsed.family}${parsed.separator}${effort}` : model
  },
  replacementReasonBeforeResume,
  movedBeforeResume: (cursor, launch) =>
    replacementReasonBeforeResume(cursor, launch) !== undefined,
  movedAfterResume: (cursor, response) => {
    const model = readAgyConversationBackend(cursor)?.model
    const { ids, current } = resumeModelInventory(response)
    return Boolean(
      ids.length && ((model && !ids.includes(model)) || (current && !ids.includes(current)))
    )
  },
  resumeModel: (cursor, response, options) => {
    const model = readAgyConversationBackend(cursor)?.model
    if (!model || !resumeModelInventory(response).ids.includes(model)) {
      return undefined
    }
    const available = response.models?.availableModels ?? []
    const active = response.models?.currentModelId
    const initial = response.configOptions ?? []
    const initialModel = acpSelectByCategory(initial, 'model')
    const currentModel = acpSelectByCategory(options.configOptions, 'model')
    const effort = parseAntigravityLevelModelId(model)?.level
    const agreesWithEffort = (config: readonly SessionConfigOption[]) => {
      const reported = acpEffortOption(config)?.currentValue
      return effort === undefined || reported === undefined || reported === effort
    }
    return {
      model,
      confirmed:
        (!active || active === model) &&
        agreesWithEffort(initial) &&
        (!initialModel ||
          (currentModel !== null &&
            confirmsAgyModelConfig(model, initial, available, active === model))) &&
        (currentModel
          ? confirmsAgyModelConfig(
              model,
              options.configOptions,
              available,
              active === model && initialModel?.currentValue === currentModel.currentValue
            )
          : active === model &&
            options.concreteModelId() === model &&
            agreesWithEffort(options.configOptions)),
      confirmsWrite: (fromConfig) =>
        fromConfig
          ? confirmsAgyModelConfig(model, options.configOptions, available, false)
          : options.concreteModelId() === model && agreesWithEffort(options.configOptions)
    }
  }
}

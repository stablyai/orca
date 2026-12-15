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
    const option = modelSelectOption(response)
    const startupModel =
      validCursorModel(response.models?.currentModelId) ?? validCursorModel(option?.currentValue)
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
    const { ids, current } = resumeModelInventory(response)
    return Boolean(
      ids.length && ((model && !ids.includes(model)) || (current && !ids.includes(current)))
    )
  },
  offeredResumeModel: (cursor, response) => {
    const model = validCursorModel(readAgyConversationBackend(cursor)?.model)
    return model && resumeModelInventory(response).ids.includes(model) ? model : undefined
  }
}

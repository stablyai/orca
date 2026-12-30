import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  isBuiltInAiVaultAgent,
  isAiVaultAgent,
  type AiVaultAgent,
  type AiVaultSessionTitleKind
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import { measureUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { writeConversationReferenceDrag } from '../../../conversation-reference-drag'

export const AI_VAULT_SESSION_DRAG_TYPE = 'application/x-orca-ai-vault-session'
export const AI_VAULT_SESSION_DRAG_START_EVENT = 'orca-ai-vault-session-drag-start'
export const AI_VAULT_SESSION_DRAG_END_EVENT = 'orca-ai-vault-session-drag-end'
export const AI_VAULT_SESSION_DRAG_PAYLOAD_MAX_BYTES = 16 * 1024

export type AiVaultSessionDragPayload = {
  agent: AiVaultAgent
  sessionId: string
  sessionTitle?: string
  sessionTitleKind?: AiVaultSessionTitleKind
  structuredSession?: { sessionId: string; workspaceId: string }
  title: string
  command: string
  // Name the session filesystem so drop targets reject SSH panes that cannot reach it.
  sessionFilePath?: string
  sessionExecutionHostId?: ExecutionHostId
  codexHome?: string | null
  // Repinning rebuilds from cwd: null means no cd, absent means an older payload lacks recoverable cwd.
  sessionCwd?: string | null
  // Why: drag/drop resume must preserve planned env mutations/default args, not just the command.
  env?: Record<string, string>
  envToDelete?: string[]
  launchConfig?: SleepingAgentLaunchConfig
  realHomeStartup?: {
    command: string
    env?: Record<string, string>
    envToDelete?: string[]
    launchConfig?: SleepingAgentLaunchConfig
  }
}

let activeAiVaultSessionDragPayload: AiVaultSessionDragPayload | null = null

type SerializedAiVaultSessionDragPayload = AiVaultSessionDragPayload & {
  kind: 'ai-vault-session'
  version: 1
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isStructuredSession(
  value: unknown
): value is NonNullable<AiVaultSessionDragPayload['structuredSession']> {
  if (!value || typeof value !== 'object') {
    return false
  }
  const structured = value as Record<string, unknown>
  return isNonEmptyString(structured.sessionId) && isNonEmptyString(structured.workspaceId)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  return Object.values(value).every((entry) => typeof entry === 'string')
}

function isEnvDeletionList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    value.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 256)
  )
}

function isLaunchConfig(value: unknown): value is SleepingAgentLaunchConfig {
  if (!value || typeof value !== 'object') {
    return false
  }
  const config = value as Partial<SleepingAgentLaunchConfig>
  return (
    (config.agentCommand === undefined || typeof config.agentCommand === 'string') &&
    typeof config.agentArgs === 'string' &&
    isStringRecord(config.agentEnv) &&
    (config.ompResumeFilePath === undefined || isNonEmptyString(config.ompResumeFilePath))
  )
}

function isSerializedPayload(value: unknown): value is SerializedAiVaultSessionDragPayload {
  if (!value || typeof value !== 'object') {
    return false
  }
  const payload = value as Partial<SerializedAiVaultSessionDragPayload>
  return (
    payload.kind === 'ai-vault-session' &&
    payload.version === 1 &&
    isAiVaultAgent(payload.agent) &&
    isNonEmptyString(payload.sessionId) &&
    (payload.structuredSession === undefined || isStructuredSession(payload.structuredSession)) &&
    isNonEmptyString(payload.title) &&
    (payload.sessionTitle === undefined || isNonEmptyString(payload.sessionTitle)) &&
    (payload.sessionTitleKind === undefined ||
      (isNonEmptyString(payload.sessionTitle) &&
        (payload.sessionTitleKind === 'named' || payload.sessionTitleKind === 'fallback'))) &&
    (payload.structuredSession
      ? typeof payload.command === 'string'
      : isNonEmptyString(payload.command)) &&
    (payload.sessionFilePath === undefined || isNonEmptyString(payload.sessionFilePath)) &&
    (payload.sessionExecutionHostId === undefined ||
      Boolean(normalizeExecutionHostId(payload.sessionExecutionHostId))) &&
    (payload.codexHome === undefined ||
      payload.codexHome === null ||
      isNonEmptyString(payload.codexHome)) &&
    (payload.sessionCwd === undefined ||
      payload.sessionCwd === null ||
      isNonEmptyString(payload.sessionCwd)) &&
    (payload.env === undefined || isStringRecord(payload.env)) &&
    (payload.envToDelete === undefined || isEnvDeletionList(payload.envToDelete)) &&
    (payload.launchConfig === undefined || isLaunchConfig(payload.launchConfig)) &&
    (payload.realHomeStartup === undefined || isResumeStartup(payload.realHomeStartup))
  )
}

function isResumeStartup(
  value: unknown
): value is NonNullable<AiVaultSessionDragPayload['realHomeStartup']> {
  if (!value || typeof value !== 'object') {
    return false
  }
  const startup = value as NonNullable<AiVaultSessionDragPayload['realHomeStartup']>
  return (
    isNonEmptyString(startup.command) &&
    (startup.env === undefined || isStringRecord(startup.env)) &&
    (startup.envToDelete === undefined || isEnvDeletionList(startup.envToDelete)) &&
    (startup.launchConfig === undefined || isLaunchConfig(startup.launchConfig))
  )
}

export function writeAiVaultSessionDragData(
  dataTransfer: DataTransfer,
  payload: AiVaultSessionDragPayload
): void {
  const referenceSource = payload.structuredSession
    ? {
        kind: 'structured' as const,
        sessionId: payload.structuredSession.sessionId,
        workspaceId: payload.structuredSession.workspaceId
      }
    : isBuiltInAiVaultAgent(payload.agent)
      ? {
          kind: 'transcript' as const,
          agent: payload.agent,
          sessionId: payload.sessionId,
          ...(payload.sessionFilePath ? { filePath: payload.sessionFilePath } : {}),
          codexHome: payload.codexHome
        }
      : null
  if (referenceSource) {
    writeConversationReferenceDrag(dataTransfer, {
      source: referenceSource,
      title: sliceAtCodeUnitLimit(payload.title, 1024),
      executionHostId: payload.sessionExecutionHostId ?? 'local'
    })
  }
  let effectivePayload = payload
  let serialized = JSON.stringify({ kind: 'ai-vault-session', version: 1, ...effectivePayload })
  if (
    isAiVaultSessionDragPayloadTooLarge(serialized) &&
    (payload.sessionTitle !== undefined || payload.sessionTitleKind !== undefined)
  ) {
    // Optional title seeding must not push an otherwise valid drag launch over the 16 KiB cap.
    const { sessionTitle: _title, sessionTitleKind: _kind, ...withoutSessionTitle } = payload
    effectivePayload = withoutSessionTitle
    serialized = JSON.stringify({ kind: 'ai-vault-session', version: 1, ...effectivePayload })
  }
  if (isAiVaultSessionDragPayloadTooLarge(serialized)) {
    activeAiVaultSessionDragPayload = null
    dataTransfer.effectAllowed = 'copy'
    dataTransfer.setData(AI_VAULT_SESSION_DRAG_TYPE, '')
    return
  }
  activeAiVaultSessionDragPayload = { ...effectivePayload }
  dataTransfer.effectAllowed = 'copy'
  // Avoid text/plain so native terminal drops cannot paste the resume command before Orca handles it.
  dataTransfer.setData(AI_VAULT_SESSION_DRAG_TYPE, serialized)
}

export function hasAiVaultSessionDragData(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(AI_VAULT_SESSION_DRAG_TYPE)
}

export function clearAiVaultSessionDragData(): void {
  activeAiVaultSessionDragPayload = null
}

export function readAiVaultSessionDragData(
  dataTransfer: DataTransfer
): AiVaultSessionDragPayload | null {
  const raw = dataTransfer.getData(AI_VAULT_SESSION_DRAG_TYPE)
  if (!raw) {
    return hasAiVaultSessionDragData(dataTransfer) ? activeAiVaultSessionDragPayload : null
  }
  if (isAiVaultSessionDragPayloadTooLarge(raw)) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isSerializedPayload(parsed)) {
      return null
    }
    const {
      agent,
      sessionId,
      sessionTitle,
      sessionTitleKind,
      structuredSession,
      title,
      command,
      sessionFilePath,
      sessionExecutionHostId,
      codexHome,
      sessionCwd,
      env,
      envToDelete,
      launchConfig,
      realHomeStartup
    } = parsed
    return {
      agent,
      sessionId,
      ...(sessionTitle ? { sessionTitle, ...(sessionTitleKind ? { sessionTitleKind } : {}) } : {}),
      ...(structuredSession ? { structuredSession } : {}),
      title,
      command,
      ...(sessionFilePath ? { sessionFilePath } : {}),
      ...(sessionExecutionHostId ? { sessionExecutionHostId } : {}),
      ...(codexHome !== undefined ? { codexHome } : {}),
      ...(sessionCwd !== undefined ? { sessionCwd } : {}),
      ...(env ? { env } : {}),
      ...(envToDelete ? { envToDelete } : {}),
      ...(launchConfig ? { launchConfig } : {}),
      ...(realHomeStartup ? { realHomeStartup } : {})
    }
  } catch {
    return null
  }
}

function isAiVaultSessionDragPayloadTooLarge(raw: string): boolean {
  return (
    raw.length > AI_VAULT_SESSION_DRAG_PAYLOAD_MAX_BYTES ||
    measureUtf8ByteLength(raw, {
      stopAfterBytes: AI_VAULT_SESSION_DRAG_PAYLOAD_MAX_BYTES
    }).exceededLimit
  )
}

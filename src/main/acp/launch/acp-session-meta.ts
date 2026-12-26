import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  acpSessionPermissionMeta,
  assertAcpSessionPermissionAvailable
} from '../session/start/acp-session-permission'
import { isPlainRecord } from '../../../shared/validation/plain-record'

function appendedPrompt(antigravity: Record<string, unknown>): string | undefined {
  const prompt = antigravity.systemPrompt
  return isPlainRecord(prompt) && typeof prompt.append === 'string' ? prompt.append : undefined
}

export function acpSessionPermissionOpen(
  launch: { spec: Pick<AcpLaunchSpec, 'agent'>; version?: string },
  acquire: { permissionMode?: AgentChatPermissionChoice },
  initialized: { agentInfo?: { version?: string } | null }
): { permissionMode?: AgentChatPermissionChoice } {
  assertAcpSessionPermissionAvailable(
    launch.spec.agent,
    acquire.permissionMode,
    launch.version,
    initialized.agentInfo?.version
  )
  return acquire.permissionMode ? { permissionMode: acquire.permissionMode } : {}
}

/** Later layers win, but Antigravity takes one appended prompt, so every layer's text is kept. */
export function acpSessionStartMeta(
  spec: Pick<AcpLaunchSpec, 'sessionMeta'>,
  ...layers: (Readonly<Record<string, unknown>> | undefined)[]
): { _meta?: Record<string, unknown> } {
  let meta: Record<string, unknown> = { ...spec.sessionMeta }
  for (const layer of layers) {
    const base = meta.antigravity
    const added = layer?.antigravity
    meta = { ...meta, ...layer }
    if (isPlainRecord(base) && isPlainRecord(added)) {
      const append = [appendedPrompt(base), appendedPrompt(added)].filter(Boolean).join('\n\n')
      meta.antigravity = { ...base, ...added, ...(append ? { systemPrompt: { append } } : {}) }
    }
  }
  return Object.keys(meta).length ? { _meta: meta } : {}
}

// agy persists session/new's systemPrompt.append in its DB, so resending it on reopen duplicates it and busts Gemini's prefix cache (#53195).
function withoutAntigravitySystemPrompt(
  meta: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> | undefined {
  if (!meta || !isPlainRecord(meta.antigravity) || !('systemPrompt' in meta.antigravity)) {
    return meta
  }
  const { systemPrompt: _dropped, ...antigravity } = meta.antigravity
  const { antigravity: _removed, ...rest } = meta
  if (Object.keys(antigravity).length > 0) {
    return { ...rest, antigravity }
  }
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** Session-open `_meta` and `additionalDirectories` for `session/new`, `load`, and `resume`. */
export function acpSessionOpenFields(
  launch: {
    spec: Pick<AcpLaunchSpec, 'agent' | 'sessionMeta'>
    sessionMeta?: Readonly<Record<string, unknown>>
    resumeSessionMeta?: Readonly<Record<string, unknown>>
    sessionMetaOptional?: true
    additionalDirectories?: readonly string[]
    permissionMode?: AgentChatPermissionChoice
    fullAccess?: boolean
  },
  resolvedMeta: Readonly<Record<string, unknown>> | undefined,
  sessionMetaRefused: boolean,
  resume: boolean,
  permissionOpen?: { permissionMode?: AgentChatPermissionChoice }
): { _meta?: Record<string, unknown>; additionalDirectories?: string[] } {
  const launchMeta = sessionMetaRefused
    ? undefined
    : resume
      ? launch.resumeSessionMeta
      : launch.sessionMeta
  const permissionMeta = sessionMetaRefused
    ? undefined
    : acpSessionPermissionMeta(
        launch.spec.agent,
        permissionOpen?.permissionMode ??
          launch.permissionMode ??
          (launch.fullAccess ? 'full-access' : 'ask')
      )
  const openResolvedMeta = resume ? withoutAntigravitySystemPrompt(resolvedMeta) : resolvedMeta
  return {
    ...acpSessionStartMeta(launch.spec, permissionMeta, openResolvedMeta, launchMeta),
    ...(!sessionMetaRefused && launch.additionalDirectories?.length
      ? { additionalDirectories: [...launch.additionalDirectories] }
      : {})
  }
}

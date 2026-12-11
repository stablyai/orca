import type { AcpLaunchSpec } from './acp-launch-contract'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpSessionSystemPrompt } from '../protocol/acp-session-setup'
import { isPlainRecord } from '../../../shared/validation/plain-record'

function appendedPrompt(antigravity: Record<string, unknown>): string | undefined {
  const prompt = antigravity.systemPrompt
  return isPlainRecord(prompt) && typeof prompt.append === 'string' ? prompt.append : undefined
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
    spec: Pick<AcpLaunchSpec, 'sessionMeta'>
    sessionMeta?: Readonly<Record<string, unknown>>
    resumeSessionMeta?: Readonly<Record<string, unknown>>
    sessionMetaOptional?: true
    additionalDirectories?: readonly string[]
    systemPrompt?: AcpSessionSystemPrompt
  },
  resolvedMeta: Readonly<Record<string, unknown>> | undefined,
  sessionMetaRefused: boolean,
  resume: boolean,
  initialized?: InitializeResponse,
  agentName?: string
): {
  _meta?: Record<string, unknown>
  additionalDirectories?: string[]
  systemPrompt?: AcpSessionSystemPrompt
} {
  const launchMeta = sessionMetaRefused
    ? undefined
    : resume
      ? launch.resumeSessionMeta
      : launch.sessionMeta
  const openResolvedMeta = resume ? withoutAntigravitySystemPrompt(resolvedMeta) : resolvedMeta
  const systemPrompt = initialized
    ? acceptedSystemPrompt(launch, initialized, agentName ?? '')
    : undefined
  return {
    ...acpSessionStartMeta(launch.spec, openResolvedMeta, launchMeta),
    ...(!sessionMetaRefused && launch.additionalDirectories?.length
      ? { additionalDirectories: [...launch.additionalDirectories] }
      : {}),
    ...(systemPrompt ? { systemPrompt } : {})
  }
}

function acceptedSystemPrompt(
  launch: { systemPrompt?: AcpSessionSystemPrompt; sessionMetaOptional?: true },
  initialized: InitializeResponse,
  agentName: string
): AcpSessionSystemPrompt | undefined {
  const { systemPrompt } = launch
  if (!systemPrompt || initialized.agentCapabilities?.sessionCapabilities?.systemPrompt != null) {
    return systemPrompt
  }
  if (!launch.sessionMetaOptional) {
    const version = initialized.agentInfo?.version
    throw new Error(
      `${agentName}${version ? ` ${version}` : ''} cannot take this chat's standing instructions, so it did not start`
    )
  }
  return undefined
}

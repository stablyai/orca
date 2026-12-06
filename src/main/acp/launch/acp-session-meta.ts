import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AcpInstructionsLaunch } from './acp-instructions'
import type { InitializeResponse } from '../generated/acp-protocol.generated'

export function acpAcceptedInstructions(
  launch: AcpInstructionsLaunch,
  initialized: InitializeResponse,
  agentName: string
): { sessionMetaRefused: boolean; systemPrompt?: AcpInstructionsLaunch['systemPrompt'] } {
  const { systemPrompt } = launch
  const sessionMetaRefused = Boolean(
    launch.sessionMeta && launch.takesSessionMeta && !launch.takesSessionMeta(initialized)
  )
  const systemPromptRefused =
    systemPrompt && initialized.agentCapabilities?.sessionCapabilities?.systemPrompt == null
  if ((sessionMetaRefused || systemPromptRefused) && !launch.sessionInstructionsOptional) {
    const version = initialized.agentInfo?.version
    throw new Error(
      `${agentName}${version ? ` ${version}` : ''} cannot take this chat's standing instructions, so it did not start`
    )
  }
  return { sessionMetaRefused, systemPrompt: systemPromptRefused ? undefined : systemPrompt }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function appendedPrompt(antigravity: Record<string, unknown>): string | undefined {
  const prompt = antigravity.systemPrompt
  return record(prompt) && typeof prompt.append === 'string' ? prompt.append : undefined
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
    if (record(base) && record(added)) {
      const append = [appendedPrompt(base), appendedPrompt(added)].filter(Boolean).join('\n\n')
      meta.antigravity = { ...base, ...added, ...(append ? { systemPrompt: { append } } : {}) }
    }
  }
  return Object.keys(meta).length ? { _meta: meta } : {}
}

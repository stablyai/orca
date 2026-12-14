import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'
import type { AcpLaunchSpec } from './acp-launch-contract'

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

/** Session-open `_meta` and `additionalDirectories` for `session/new`, `load`, and `resume`. */
export function acpSessionOpenFields(
  launch: {
    spec: Pick<AcpLaunchSpec, 'sessionMeta'>
    sessionMeta?: Readonly<Record<string, unknown>>
    resumeSessionMeta?: Readonly<Record<string, unknown>>
    sessionMetaOptional?: true
    additionalDirectories?: readonly string[]
  },
  resolvedMeta: Readonly<Record<string, unknown>> | undefined,
  sessionMetaRefused: boolean,
  resume: boolean
): { _meta?: Record<string, unknown>; additionalDirectories?: string[] } {
  const launchMeta = sessionMetaRefused
    ? undefined
    : resume
      ? launch.resumeSessionMeta
      : launch.sessionMeta
  return {
    ...acpSessionStartMeta(launch.spec, resolvedMeta, launchMeta),
    ...(!sessionMetaRefused && launch.additionalDirectories?.length
      ? { additionalDirectories: [...launch.additionalDirectories] }
      : {})
  }
}

export type ResolveSessionMeta = (input: {
  sessionId: string
  botTarget?: string | null
  command: string
  prefixArgs: readonly string[]
  initialized: InitializeResponse
  cwd: string
  env: Readonly<Record<string, string>>
  signal?: AbortSignal
}) => Promise<Readonly<Record<string, unknown>> | undefined>

export function resolveAcpSessionMeta(
  launch: AcpStructuredLaunch,
  sessionId: string,
  initialized: InitializeResponse,
  signal?: AbortSignal
) {
  const { command, prefixArgs, cwd, env, botTarget } = launch
  return launch.spec.resolveSessionMeta?.({
    sessionId,
    botTarget,
    command,
    prefixArgs,
    initialized,
    cwd,
    env,
    signal
  })
}

export type AcpLaunchResume = {
  sessionId: string
  key: string
  cursor?: string
  /** True when the head provider handle was adopted from external history (`origin === 'adopted'`). */
  adopted?: true
  /** True when the chat journal durably recorded this provider session as poisoned. */
  poisoned?: boolean
  /** A chat-created session with no exchanged turn may never have been saved. */
  mayBeUnsaved: () => Promise<boolean>
  /** The writer decides which lost conversations still need warning rows. */
  lossKeys: readonly { key: string; reason: string }[]
} | null

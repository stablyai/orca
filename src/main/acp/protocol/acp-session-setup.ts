import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { z } from 'zod'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpInstructionsLaunch } from '../launch/acp-instructions'
import {
  AcpAuthRequiredError,
  AcpRpcError,
  acpAuthRequiredError,
  markAcpAuthenticateFailure
} from '../transport/acp-errors'
import {
  NewSessionResponseSchema,
  LoadSessionResponseSchema,
  ResumeSessionResponseSchema,
  AuthenticateResponseSchema,
  SessionModelStateSchema,
  type InitializeResponse,
  type McpServer,
  type NewSessionRequest
} from '../generated/acp-protocol.generated'
import { isStdioMcpServer } from '../launch/acp-mcp-server'

const newSessionSchema = lazyZodSchema(() =>
  NewSessionResponseSchema.extend({
    models: SessionModelStateSchema.optional()
  })
)
const loadSessionSchema = lazyZodSchema(() =>
  LoadSessionResponseSchema.extend({
    models: SessionModelStateSchema.optional()
  })
)
const resumeSessionSchema = lazyZodSchema(() =>
  ResumeSessionResponseSchema.extend({
    models: SessionModelStateSchema.optional()
  })
)
const systemPromptCapability = lazyZodSchema(() =>
  z.object({
    agentCapabilities: z.object({
      sessionCapabilities: z.object({ systemPrompt: z.object({}) })
    })
  })
)

export type AcpSessionStarted =
  | { kind: 'new'; sessionId: string; response: z.infer<typeof newSessionSchema> }
  | { kind: 'load'; sessionId: string; response: z.infer<typeof loadSessionSchema> }
  | { kind: 'resume'; sessionId: string; response: z.infer<typeof resumeSessionSchema> }
export type AcpSessionStartOptions = NewSessionRequest & {
  systemPrompt?: AcpInstructionsLaunch['systemPrompt']
  sessionId?: string
  resumePreference?: 'load' | 'resume'
  authMethodId?: string
  authenticateBeforeSession?: boolean
  authMethodUnavailableMessage?: string
}

/** Auth setup options for `connection.start()`, shared by chat starts and discovery sessions. */
export function acpSessionAuthOptions(
  spec: {
    authMethod?: (input: {
      advertised: readonly string[]
      antigravityChatAuth?: AntigravityChatAuthConfig
      env: Readonly<Record<string, string>>
    }) => string | undefined
    authMethodBeforeSession?: true
    authMethodUnavailableMessage?: string
  },
  initialized: InitializeResponse,
  env: Readonly<Record<string, string>>,
  antigravityChatAuth?: AntigravityChatAuthConfig
): Pick<
  AcpSessionStartOptions,
  'authMethodId' | 'authenticateBeforeSession' | 'authMethodUnavailableMessage'
> {
  const authMethodId = spec.authMethod?.({
    advertised: (initialized.authMethods ?? []).map((method) => method.id),
    env,
    antigravityChatAuth
  })
  return {
    authMethodId,
    ...(spec.authMethodBeforeSession ? { authenticateBeforeSession: true } : {}),
    authMethodUnavailableMessage: spec.authMethodUnavailableMessage
  }
}
type Request = <T>(
  method: string,
  params: unknown,
  schema: z.ZodType<T>,
  received?: (response: T) => void
) => Promise<T>

async function authenticateAcpSession(
  initialized: InitializeResponse,
  options: Pick<AcpSessionStartOptions, 'authMethodId' | 'authMethodUnavailableMessage'>,
  request: Request
): Promise<boolean> {
  const method = initialized.authMethods?.find((candidate) => candidate.id === options.authMethodId)
  if (!method) {
    if (initialized.authMethods && options.authMethodId && options.authMethodUnavailableMessage) {
      throw markAcpAuthenticateFailure(
        withProviderDiagnostic(
          new AcpRpcError(-32602, options.authMethodUnavailableMessage),
          providerDiagnostic(options.authMethodUnavailableMessage, 'person')
        )
      )
    }
    return false
  }
  try {
    await request('authenticate', { methodId: method.id }, AuthenticateResponseSchema)
    return true
  } catch (failure) {
    if (failure instanceof AcpAuthRequiredError) {
      throw markAcpAuthenticateFailure(acpAuthRequiredError(failure, initialized.authMethods))
    }
    throw markAcpAuthenticateFailure(failure)
  }
}

// An absent field keeps every server, unlike the spec's stdio-only default:
// Hermes and Droid omit it yet take http.
function advertisedMcpServers(servers: McpServer[], initialized: InitializeResponse): McpServer[] {
  const transports = initialized.agentCapabilities?.mcpCapabilities
  if (!transports) {
    return servers
  }
  return servers.filter((server) => {
    if (isStdioMcpServer(server) || transports[server.type] === true) {
      return true
    }
    console.warn(
      `[acp] MCP server "${server.name}" left out: the agent doesn't advertise ${server.type} MCP servers`
    )
    return false
  })
}

function advertisedAdditionalDirectories(
  directories: readonly string[] | undefined,
  initialized: InitializeResponse
): string[] | undefined {
  if (
    !directories?.length ||
    initialized.agentCapabilities?.sessionCapabilities?.additionalDirectories == null
  ) {
    return undefined
  }
  return [...directories]
}

export async function setupAcpSession(
  initialized: InitializeResponse,
  options: AcpSessionStartOptions,
  request: Request,
  received?: (started: AcpSessionStarted) => void
): Promise<AcpSessionStarted> {
  const {
    sessionId,
    resumePreference,
    authMethodId: _auth,
    authenticateBeforeSession: _before,
    authMethodUnavailableMessage: _unavailable,
    additionalDirectories: requestedAdditionalDirectories,
    ...rest
  } = options
  const additionalDirectories = advertisedAdditionalDirectories(
    requestedAdditionalDirectories,
    initialized
  )
  const params = {
    ...rest,
    ...(additionalDirectories ? { additionalDirectories } : {}),
    mcpServers: advertisedMcpServers(rest.mcpServers, initialized)
  }
  const setup = async (): Promise<AcpSessionStarted> => {
    const { systemPrompt, ...sessionParams } = params
    if (sessionId === undefined) {
      if (systemPrompt && !systemPromptCapability.safeParse(initialized).success) {
        throw new AcpRpcError(-32601, 'ACP agent cannot take this chat’s standing instructions')
      }
      const response = await request(
        'session/new',
        { ...sessionParams, ...(systemPrompt ? { systemPrompt } : {}) },
        newSessionSchema,
        (response) => received?.({ kind: 'new', sessionId: response.sessionId, response })
      )
      return { kind: 'new', sessionId: response.sessionId, response }
    }
    const capabilities = initialized.agentCapabilities
    const load = capabilities?.loadSession === true
    const resume = capabilities?.sessionCapabilities?.resume != null
    if (load && (resumePreference !== 'resume' || !resume)) {
      return {
        kind: 'load',
        sessionId,
        response: await request(
          'session/load',
          { ...sessionParams, sessionId },
          loadSessionSchema,
          (response) => received?.({ kind: 'load', sessionId, response })
        )
      }
    }
    if (resume) {
      return {
        kind: 'resume',
        sessionId,
        response: await request(
          'session/resume',
          { ...sessionParams, sessionId },
          resumeSessionSchema,
          (response) => received?.({ kind: 'resume', sessionId, response })
        )
      }
    }
    throw new AcpRpcError(-32601, 'ACP agent cannot load or resume this session')
  }
  if (options.authenticateBeforeSession && options.authMethodId) {
    if (!(await authenticateAcpSession(initialized, options, request))) {
      throw markAcpAuthenticateFailure(
        new AcpRpcError(-32602, `ACP agent does not advertise auth method ${options.authMethodId}`)
      )
    }
    return await setup()
  }
  try {
    return await setup()
  } catch (error) {
    if (!(error instanceof AcpAuthRequiredError)) {
      throw error
    }
    const required = acpAuthRequiredError(error, initialized.authMethods)
    if (!(await authenticateAcpSession(initialized, options, request))) {
      throw required
    }
    return await setup()
  }
}

/**
 * The session a kept agent already runs, from its kept start answer, so a reattach never reloads
 * it (a load replays history and may replace the live session). Null when it can't be read or is
 * another session than the one asked for.
 */
export function keptAcpSessionStart(
  kept: { method: string; result: unknown; sessionId?: string },
  sessionId: string | undefined
): AcpSessionStarted | null {
  if (kept.method === 'session/new') {
    const parsed = newSessionSchema.safeParse(kept.result)
    if (!parsed.success || (sessionId !== undefined && parsed.data.sessionId !== sessionId)) {
      return null
    }
    return sessionId === undefined
      ? { kind: 'new', sessionId: parsed.data.sessionId, response: parsed.data }
      : { kind: 'resume', sessionId, response: parsed.data }
  }
  // A reopen of another session than the chat's (its session changed while the agent ran) can't
  // carry the chat on.
  if (sessionId === undefined || (kept.sessionId !== undefined && kept.sessionId !== sessionId)) {
    return null
  }
  const parsed = (
    kept.method === 'session/load' ? loadSessionSchema : resumeSessionSchema
  ).safeParse(kept.result)
  return parsed.success ? { kind: 'resume', sessionId, response: parsed.data } : null
}

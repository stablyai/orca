import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpAgentError } from '../transport/acp-errors'

export const ACP_AUTH_REQUIRED_CODE = -32000

export type AcpAuthErrorContext = {
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string>>
  pid?: number
  launchedAtMs?: number
  antigravityChatAuth?: AntigravityChatAuthConfig
}

/** Reclassifies an agent `-32000` auth error (for example a transient OAuth refresh network
 *  failure logged by the agent) before Orca treats it as signed out. */
export type AcpAuthErrorClassifier = (
  error: AcpAgentError,
  context: AcpAuthErrorContext
) => Promise<Error | null>

export async function rethrowClassifiedAcpAuthError(
  classifier: AcpAuthErrorClassifier | undefined,
  error: unknown,
  context: AcpAuthErrorContext
): Promise<never> {
  if (classifier && error instanceof AcpAgentError && error.code === ACP_AUTH_REQUIRED_CODE) {
    const classified = await classifier(error, context)
    if (classified) {
      throw classified
    }
  }
  throw error
}

export function startAcpSessionClassified(
  connection: Pick<AcpStructuredConnection, 'start' | 'pid'>,
  startOptions: Parameters<AcpStructuredConnection['start']>[0],
  acceptSession: Parameters<AcpStructuredConnection['start']>[1],
  launch: {
    spec: { classifyAuthError?: AcpAuthErrorClassifier }
    args: readonly string[]
    cwd: string
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
  },
  launchedAtMs: number
): ReturnType<AcpStructuredConnection['start']> {
  return connection.start(startOptions, acceptSession).catch((error: unknown) =>
    rethrowClassifiedAcpAuthError(launch.spec.classifyAuthError, error, {
      args: launch.args,
      cwd: launch.cwd,
      env: launch.env,
      pid: connection.pid,
      launchedAtMs,
      antigravityChatAuth: launch.antigravityChatAuth
    })
  )
}

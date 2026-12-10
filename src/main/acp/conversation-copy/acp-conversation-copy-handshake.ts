import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import { checkAcpLaunchVersion } from '../launch/acp-launch-version'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { acpSessionAuthOptions } from '../protocol/acp-session-setup'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpAuthRequiredError, AcpRpcError } from '../transport/acp-errors'

export class AcpCopyAccountMismatchError extends Error {
  constructor() {
    super('Select the account this chat uses before opening its copy in a CLI.')
  }
}

export async function forkAdvertisedAcpConversation(
  connection: AcpStructuredConnection,
  launch: Pick<AcpStructuredLaunch, 'spec' | 'cwd' | 'env' | 'antigravityChatAuth'>,
  sessionId: string,
  agent: string
): Promise<string> {
  const initialized = await connection.initialize()
  const { agentCapabilities } = initialized
  if (agentCapabilities?.sessionCapabilities?.fork == null) {
    // Defer caching `unsupported` until the copy child exits so a failed stop cannot let a retry
    // bypass the exit-before-fallback guarantee while the child still holds the spawn window.
    connection.onExit(() => observeAcpForkSupport(agent, initialized))
    throw new AcpRpcError(-32601, 'session/fork is not advertised')
  }
  observeAcpForkSupport(agent, initialized)
  const auth = acpSessionAuthOptions(
    launch.spec,
    initialized,
    launch.env,
    launch.antigravityChatAuth
  )
  const method = auth.authMethodId
    ? initialized.authMethods?.find((candidate) => candidate.id === auth.authMethodId)
    : undefined
  if (auth.authenticateBeforeSession && auth.authMethodId) {
    if (!method) {
      throw new AcpRpcError(
        -32602,
        auth.authMethodUnavailableMessage ??
          `ACP agent does not advertise auth method ${auth.authMethodId}`
      )
    }
    await connection.authenticate(method.id)
    return connection.forkSession(sessionId, launch.cwd)
  }
  try {
    return await connection.forkSession(sessionId, launch.cwd)
  } catch (error) {
    if (!(error instanceof AcpAuthRequiredError) || !method) {
      throw error
    }
    await connection.authenticate(method.id)
    return connection.forkSession(sessionId, launch.cwd)
  }
}

/** Recheck the selected account at fork boundaries. */
export async function assertCopyAccountSelected(
  { spec, dataDirectory }: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'dataDirectory'>,
  home: AgentSessionAccountHome,
  launchEnv: Record<string, string>,
  signal: AbortSignal
): Promise<void> {
  if ('kind' in home && home.kind === 'opencode') {
    const resolving = spec.account.resolve({ launchEnv, stateDirectory: dataDirectory })
    const selected = await waitForPromiseWithSignal(resolving, signal)
    if (!agentSessionAccountHomesEqual(home, selected)) {
      throw new AcpCopyAccountMismatchError()
    }
  }
}

/** The copy runs its own agent: a downgraded CLI is named, not left to fail mid-copy. */
export async function assertCopyCliVersion(
  spec: AcpStructuredSessionAdapterDeps['spec'],
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'cwd' | 'env'>,
  signal: AbortSignal
): Promise<void> {
  const { command, prefixArgs, cwd, env } = launch
  const checking = checkAcpLaunchVersion(spec, { command, prefixArgs, cwd, env }, false)
  const version = await waitForPromiseWithSignal(checking, signal)
  if (version.status === 'tooOld') {
    throw AgentCliInstallationError.tooOld(spec.agent, version)
  }
}

import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcRequest } from '../core'

const REQUIRED_PREFIXES = [
  'orchestration.',
  'bots.',
  'connector.',
  'connectors.',
  'pairedServerAsks.'
] as const

const OPTIONAL_PREFIXES = [
  'workspaces.',
  'worktrees.',
  'terminal.',
  'agentSession.',
  'agentSessions.',
  'sessionTabs.'
] as const

/** Waits for an in-flight orchestration.db startup open before admitting RPCs that may read it. */
export function orchestrationStartupWaitFor(
  runtime: OrcaRuntimeService,
  request: RpcRequest
): Promise<void> | null {
  if (!runtime.isOrchestrationDbStartupPending?.()) {
    return null
  }
  const methodName = request.method
  if (
    request.orchestrationPeerRun !== undefined ||
    REQUIRED_PREFIXES.some((prefix) => methodName.startsWith(prefix))
  ) {
    return runtime.orchestrationDbStartupOpened()
  }
  return OPTIONAL_PREFIXES.some((prefix) => methodName.startsWith(prefix))
    ? runtime.orchestrationDbStartupOpened().catch(() => {})
    : null
}

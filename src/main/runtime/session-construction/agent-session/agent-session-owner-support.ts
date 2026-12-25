import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

export async function executionOwnerSupportsAgentSessionOperation(
  workspace: TerminalWorkspaceLaunchScope,
  operation: 'resume' | 'create',
  getLocalProvider: () => IPtyProvider | null,
  signal?: AbortSignal
): Promise<boolean> {
  // Unavailable SSH routes are not proof of an old owner; preserve the structured failure.
  const provider = workspace.connectionId ? null : getLocalProvider()
  if (!provider) {
    return true
  }
  const probe =
    operation === 'resume'
      ? provider.supportsAgentSessionClaims
      : provider.supportsAgentSessionCreateOperations
  if (!probe) {
    // Local in-process PTYs need no wire negotiation.
    return true
  }
  try {
    return (await probe.call(provider, { signal })) === true
  } catch {
    // Why: this read-only check has not launched anything, so the old route remains safe.
    return false
  }
}

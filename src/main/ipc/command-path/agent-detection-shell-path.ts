import {
  hydrateShellPath,
  mergePathSegments
} from '../../startup/shell-environment/hydrate-shell-path'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../preflight/preflight-runtime-target'

export async function hydrateShellPathForAgentDetection(
  context?: PreflightRuntimeContext,
  force: boolean | 'if-idle' = false
): Promise<void> {
  if (getPreflightWslTarget(context)) {
    return
  }
  // Daemon/SSH PATH may omit agents available in the user's shell.
  const hydration = await hydrateShellPath(force ? { force } : undefined)
  if (hydration.ok) {
    mergePathSegments(hydration.segments)
  }
}

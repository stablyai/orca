import {
  hydrateShellPath,
  mergePathSegments
} from '../../startup/shell-environment/hydrate-shell-path'
import { mergePersistedWindowsPathAsync } from '../../pty/environment/windows-environment-path'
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

/**
 * Merges the shared terminal PATH base into process.env: the registry PATH on Windows,
 * where the PowerShell profile probe cannot see later installs, and the login-shell PATH elsewhere.
 * Launch-specific additions can still require trimming whole directories at overflow.
 */
export async function refreshAgentCommandSearchPath(
  force: boolean | 'if-idle',
  context?: PreflightRuntimeContext
): Promise<void> {
  if (process.platform !== 'win32') {
    await hydrateShellPathForAgentDetection(context, force)
  } else if (!getPreflightWslTarget(context)) {
    await mergePersistedWindowsPathAsync(process.env, { forceRefresh: force === true })
  }
}

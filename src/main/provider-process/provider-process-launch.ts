import { deleteEnvKeys } from '../../shared/runtime/install-sibling-require'
import { removeAppImageRuntimeEnv } from '../pty/shell-startup/appimage-terminal-env'
import { boundWindowsPathEnv } from '../../shared/shell/launch/windows-path-budget'
import { scrubProjectSecretEnv } from '../credentials/project-secrets/project-runtime-secret-env'

export type ProviderProcessLaunch = {
  /** Host-local validation after spawn admission. Never sent to the child or daemon. */
  beforeSpawn?: () => Promise<void>
  command: string
  args: string[]
  /** Workspace directory used by the provider process itself. */
  cwd?: string
  /** Overlay on the inherited environment. */
  env?: Record<string, string>
  /** Keys stripped after the overlay. */
  envToDelete?: readonly string[]
}

export function resolveProviderChildEnv(
  launch: Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv }
  // Windows children keep only the first sorted alias, so an inherited `PATH` would shadow an overlaid `Path`.
  deleteEnvKeys(childEnv, [...Object.keys(launch.env ?? {}), ...(launch.envToDelete ?? [])])
  if (launch.env) {
    const deletedKeys = launch.envToDelete?.length ? new Set(launch.envToDelete) : null
    for (const key of Object.keys(launch.env)) {
      if (deletedKeys === null || !deletedKeys.has(key)) {
        childEnv[key] = launch.env[key]
      }
    }
  }
  scrubProjectSecretEnv(childEnv, launch.envToDelete)
  removeAppImageRuntimeEnv(childEnv)
  boundWindowsPathEnv(childEnv)
  return childEnv
}

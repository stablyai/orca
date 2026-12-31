import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_WSL_HOST_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

/** Runtime children live only on an orcad another Orca installed and launched: a Windows desktop in
 *  its own WSL distro (it sets the WSL host marker, and WSL sets the distro variables), or a
 *  computer on its SSH host. Env only, never a blocking probe. */
export function hostsRuntimeChildren(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (env[ORCAD_WSL_HOST_ENV] === '1') {
    return platform === 'linux' && Boolean(env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim())
  }
  return Boolean(env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]?.trim())
}

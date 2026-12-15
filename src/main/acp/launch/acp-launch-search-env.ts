import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import type { AcpLaunchSpec } from './acp-launch-contract'

/** The launch env with the spec's installer folders after PATH, for re-searching past an inactive shim. */
export function withInstallDirsOnPath(
  spec: AcpLaunchSpec,
  env: Record<string, string>
): Record<string, string> {
  const key = 'PATH' in env || !('Path' in env) ? 'PATH' : 'Path'
  const dirs = spec.installDirectories({ env, homePath: env.HOME ?? env.USERPROFILE ?? homedir() })
  return dirs.length === 0
    ? env
    : { ...env, [key]: [env[key], ...dirs].filter(Boolean).join(delimiter) }
}

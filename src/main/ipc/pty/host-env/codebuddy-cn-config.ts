import { join } from 'node:path'
import { resolveStructuredEnvAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import type { BuildPtyHostEnvOptions } from './types'

// CodeBuddy CN shares the `codebuddy` binary; point terminal launches at its isolated config dir.
export function applyCodeBuddyCnTerminalEnv(
  baseEnv: Record<string, string>,
  opts: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'isWsl'>
): void {
  if (opts.launchAgent !== 'codebuddy-cn' || opts.isWsl || baseEnv.CODEBUDDY_CONFIG_DIR?.trim()) {
    return
  }
  baseEnv.CODEBUDDY_CONFIG_DIR = resolveStructuredEnvAccountHomePath({
    launchEnv: baseEnv,
    variable: 'CODEBUDDY_CN_CONFIG_DIR',
    defaultPath: (homePath) => join(homePath, '.codebuddy-cn')
  })
}

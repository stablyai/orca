import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'

export type ResolvedQoderCli = {
  program: string
  env: NodeJS.ProcessEnv
}

function qoderInstallCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local')
    return [
      join(home, '.local', 'bin', 'qodercli.exe'),
      join(localAppData, 'qoder', 'bin', 'qodercli.exe'),
      join(home, '.qoder', 'bin', 'qodercli', 'qodercli.exe')
    ]
  }
  return [
    join(home, '.local', 'bin', 'qodercli'),
    join(home, '.qoder', 'bin', 'qodercli', 'qodercli')
  ]
}

export async function resolveQoderCli(
  options: {
    resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
    resolveCommand?: typeof resolveCommandOnLocalPath
    platform?: NodeJS.Platform
  } = {}
): Promise<ResolvedQoderCli | null> {
  const platform = options.platform ?? process.platform
  const env = { ...(await (options.resolveEnvironment ?? hostShellEnvironment)()) }
  const resolve = options.resolveCommand ?? resolveCommandOnLocalPath
  const fromPath = await resolve(TUI_AGENT_CONFIG.qoder.detectCmd, { platform, env })
  if (fromPath) {
    return { program: fromPath, env }
  }
  for (const candidate of qoderInstallCandidates(env, platform)) {
    if (existsSync(candidate)) {
      return { program: candidate, env }
    }
  }
  return null
}

/** Applies `configDir` as `QODER_CONFIG_DIR`, or clears it to target System default (`~/.qoder`). */
export function buildQoderConfigEnv(
  baseEnv: NodeJS.ProcessEnv,
  configDir: string | null | undefined
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv }
  if (configDir) {
    next.QODER_CONFIG_DIR = configDir
  } else {
    delete next.QODER_CONFIG_DIR
  }
  return next
}

export function getDefaultQoderConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  return join(home, '.qoder')
}

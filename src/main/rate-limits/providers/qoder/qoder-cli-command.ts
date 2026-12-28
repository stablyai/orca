import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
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
    try {
      await access(candidate)
      return { program: candidate, env }
    } catch {
      // Keep looking.
    }
  }
  return null
}

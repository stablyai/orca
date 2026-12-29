import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'

export type ResolvedQoderCli = {
  program: string
  env: NodeJS.ProcessEnv
}

function qoderInstallCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  const commandNames = getTuiAgentDetectCommands(TUI_AGENT_CONFIG.qoder).flatMap((command) =>
    platform === 'win32' ? [`${command}.exe`, command] : [command]
  )
  const directories =
    platform === 'win32'
      ? [
          join(home, '.local', 'bin'),
          join(env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local'), 'qoder', 'bin'),
          join(home, '.qoder', 'bin', 'qodercli')
        ]
      : [join(home, '.local', 'bin'), join(home, '.qoder', 'bin', 'qodercli')]
  return directories.flatMap((directory) => commandNames.map((command) => join(directory, command)))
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
  for (const command of getTuiAgentDetectCommands(TUI_AGENT_CONFIG.qoder)) {
    const fromPath = await resolve(command, { platform, env })
    if (fromPath) {
      return { program: fromPath, env }
    }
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

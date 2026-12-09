import {
  resolveStartupShell,
  tokenizeStartupCommand
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'

export async function resolveOpenCodeOnLoginPath(
  executable: string,
  scope: { env: Record<string, string>; cwd: string }
): Promise<string | null> {
  const startedAfter = Date.now()
  const shellPath = (await resolveLoginShellEnvironment()).PATH
  if (shellPath !== undefined) {
    scope.env.PATH = shellPath
  }
  const found = await resolveCommandOnLocalPath(executable, scope)
  if (found || executable.includes('/')) {
    return found
  }
  const freshPath = (await resolveLoginShellEnvironment({ startedAfter })).PATH
  if (freshPath === undefined || freshPath === scope.env.PATH) {
    return null
  }
  // Both the version probe and the subsequent model-config lookup need the corrected PATH.
  scope.env.PATH = freshPath
  return resolveCommandOnLocalPath(executable, scope)
}

export async function resolveOpenCodeDirectModelExecutable(options: {
  command: string | undefined
  env: NodeJS.ProcessEnv
  cwd?: string
  wsl?: { distro?: string }
}): Promise<string | null> {
  // WSL needs the same guest account/profile environment as its actual launch.
  if (options.wsl || !options.cwd) {
    return null
  }
  const parsed = tokenizeStartupCommand(
    options.command ?? '',
    resolveStartupShell(process.platform)
  )
  if (
    !parsed.ok ||
    parsed.tokens.length !== 1 ||
    parsed.spans.some((span) => span.divergesFromShell)
  ) {
    return null
  }
  return resolveCommandOnLocalPath(parsed.tokens[0], {
    env: options.env,
    cwd: options.cwd
  })
}

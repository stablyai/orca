import { posix, win32 } from 'node:path'
import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { codeHostReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { commandPathNeedsCwd } from '../../ipc/command-path/command-path-environment'
import type { GhExecOptions } from '../client/github-exec-scope'

/** gh reads its credentials from its config dir, so worktrees share a scope unless that dir or gh itself depends on cwd, or WSL sets the dir. */
export function githubWorktreeSharedReadScope(
  options: GhExecOptions,
  environment: NodeJS.ProcessEnv = options.env ?? process.env
): string {
  const { cwd, signal: _signal, ...shared } = options
  // Same precedence as resolveCommand: the cwd's distro runs gh, the saved distro only covers cwd-less calls.
  const wslDistro = (cwd ? parseWslUncPath(cwd)?.distro : undefined) ?? options.wslDistro
  const configPaths = process.platform !== 'win32' ? posix : win32
  const configEnvironment =
    configPaths === win32 ? mergeCommandEnvironment(environment, {}, 'win32') : environment
  const configDir =
    configEnvironment?.GH_CONFIG_DIR ||
    configEnvironment?.XDG_CONFIG_HOME ||
    (configPaths === win32
      ? configEnvironment?.APPDATA || configEnvironment?.USERPROFILE
      : configEnvironment?.HOME)
  // A WSL guest picks gh's config dir from its own env, which the host env cannot show.
  const needsCwd =
    Boolean(wslDistro) ||
    commandPathNeedsCwd(environment) ||
    !configDir ||
    !configPaths.isAbsolute(configDir) ||
    (configPaths === win32 && configPaths.parse(configDir).root.length === 1)
  return codeHostReadExecutionScope(
    { ...shared, wslDistro, ...(needsCwd ? { cwd } : {}) },
    environment
  )
}

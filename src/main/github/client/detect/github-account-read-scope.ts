import { posix, win32 } from 'node:path'
import { mergeCommandEnvironment } from '../../../../shared/shell/launch/command-environment'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { codeHostReadExecutionScope as githubReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import type { GhExecOptions } from './../github-exec-scope'

/** Cache scope for reads that depend on the gh account and host, not on which worktree asked. */
export function githubAccountReadScope(options: GhExecOptions): string {
  const { cwd, signal: _signal, ...cacheOptions } = options
  const wslDistro = options.wslDistro ?? (cwd ? parseWslUncPath(cwd)?.distro : undefined)
  const configPaths = wslDistro || process.platform !== 'win32' ? posix : win32
  const environment = options.env ?? process.env
  const configEnvironment =
    configPaths === win32 ? mergeCommandEnvironment(environment, {}, 'win32') : environment
  const configDir =
    configEnvironment?.GH_CONFIG_DIR ||
    configEnvironment?.XDG_CONFIG_HOME ||
    (configPaths === win32
      ? configEnvironment?.APPDATA || configEnvironment?.USERPROFILE
      : configEnvironment?.HOME)
  const configNeedsCwd =
    !configDir ||
    !configPaths.isAbsolute(configDir) ||
    (configPaths === win32 && configPaths.parse(configDir).root.length === 1)
  return githubReadExecutionScope({
    ...cacheOptions,
    wslDistro,
    ...(configNeedsCwd ? { cwd } : {})
  })
}

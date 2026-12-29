// This app's `orca` CLI by absolute path, as its own terminals get it (orca-cli-child-path.ts), for
// the MCP config entries that run it. Resolved once per data folder: a run's launcher doesn't move.
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isInMacTemporaryAppCopy } from '#shared/desktop-distribution/macos/mac-temporary-app-copy'
import { isOrcaCliPath } from '#shared/cli/orca-cli-display-command'
import { prependOrcaCliDirToChildPath } from './orca-cli-child-path'

const resolved = new Map<string, string | null>()

export function thisAppOrcaCliLauncher(userDataPath: string): string | null {
  if (!resolved.has(userDataPath)) {
    resolved.set(
      userDataPath,
      prependOrcaCliDirToChildPath(
        {},
        {
          isPackaged: getAppEnvironment().isPackaged(),
          userDataPath,
          resourcesPath: process.resourcesPath ?? null
        }
      )
    )
  }
  return resolved.get(userDataPath) ?? null
}

/** The launcher for files that outlive this run; null in a macOS temporary copy. */
export function lastingOrcaCliLauncher(userDataPath: string): string | null {
  const launcher = thisAppOrcaCliLauncher(userDataPath)
  return launcher && isInMacTemporaryAppCopy(launcher) ? null : launcher
}

/** The launcher, or its `alias` beside it, when a POSIX shell takes the path as one plain word. */
export function thisAppPlainOrcaCliLauncher(alias?: 'orca-ide'): string | null {
  if (process.platform === 'win32' || !hasAppEnvironment()) {
    return null
  }
  const launcher = thisAppOrcaCliLauncher(getAppEnvironment().getPath('userData'))
  const path = launcher && alias ? join(dirname(launcher), alias) : launcher
  return path && isOrcaCliPath(path) ? path : null
}

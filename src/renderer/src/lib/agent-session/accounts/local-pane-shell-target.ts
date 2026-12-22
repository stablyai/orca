import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  isWslShellName,
  resolveLocalWindowsTerminalRuntimeOptions
} from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { getRendererAppPlatform } from '../../../app-shell/platform/renderer-app-platform'

export type LocalPaneShellTarget =
  | { runtime: 'host' }
  | { runtime: 'wsl'; wslDistro: string | null }

/** Mirrors main's spawn: a WSL cwd picks its own distro whatever the project runtime or shell says. */
export function resolveLocalPaneShellTarget(args: {
  cwd: string | null
  shellOverride: string | undefined
  settings: GlobalSettings | null
  /** Called only when the cwd doesn't decide. */
  resolveProjectRuntime: () => ProjectExecutionRuntimeResolution | undefined
}): LocalPaneShellTarget {
  const wslPath = args.cwd ? parseWslUncPath(args.cwd) : null
  if (wslPath) {
    return { runtime: 'wsl', wslDistro: wslPath.distro }
  }
  if (getRendererAppPlatform() !== 'win32') {
    return { runtime: 'host' }
  }
  const projectRuntime = args.resolveProjectRuntime()
  if (projectRuntime?.status === 'repair-required') {
    // The shared resolver throws for these, which would reject a caller's whole pane batch.
    return { runtime: 'wsl', wslDistro: projectRuntime.repair.preferredRuntime.distro }
  }
  const shell = resolveLocalWindowsTerminalRuntimeOptions({
    requestedShellOverride: args.shellOverride,
    settings: args.settings ?? undefined,
    projectRuntime
  })
  return isWslShellName(shell.shellOverride)
    ? { runtime: 'wsl', wslDistro: shell.terminalWindowsWslDistro }
    : { runtime: 'host' }
}

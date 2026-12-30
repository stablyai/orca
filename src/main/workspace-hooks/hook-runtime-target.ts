import { parseWslPath } from '../wsl/filesystem/unc-path-access'
import { windowsDrivePathToLinux } from '#shared/file-access/wsl-paths'
import { settleWslAutomountRoot, wslAutomountRootFor } from '../wsl/filesystem/wsl-automount-root'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'

export type HookRuntimeTarget = {
  wslDistro?: string | null
}

export function getHookRuntimeTarget(
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget
): HookRuntimeTarget | undefined {
  if (!projectRuntime) {
    return undefined
  }

  if ('status' in projectRuntime) {
    if (projectRuntime.status === 'repair-required') {
      return projectRuntime.repair.preferredRuntime.kind === 'wsl'
        ? { wslDistro: projectRuntime.repair.preferredRuntime.distro }
        : undefined
    }
    return projectRuntime.runtime.kind === 'wsl'
      ? { wslDistro: projectRuntime.runtime.distro }
      : undefined
  }

  return projectRuntime.wslDistro ? { wslDistro: projectRuntime.wslDistro } : undefined
}

export type HookWslContext = {
  distro: string
  root: string
  toShellPath: (path: string) => string
}

export function hookWslDistro(cwd: string, target: HookRuntimeTarget | undefined) {
  return parseWslPath(cwd)?.distro ?? target?.wslDistro?.trim()
}

export function getHookWslContext(
  cwd: string,
  target: HookRuntimeTarget | undefined,
  runnerPaths: readonly string[]
) {
  const distro = hookWslDistro(cwd, target)
  return distro ? resolveHookWslPaths(distro, [cwd, ...runnerPaths]) : null
}

export async function resolveHookWslPaths(
  distro: string,
  paths: readonly string[],
  hookDeadline?: number
): Promise<HookWslContext | null> {
  if (paths.some((path) => /^[a-z]:[/\\]/i.test(path))) {
    // Preparing a runner writes a file, so only an actual hook may start a stopped distro.
    const controller = hookDeadline === undefined ? null : new AbortController()
    const lookup = settleWslAutomountRoot(
      distro,
      controller
        ? { signal: controller.signal }
        : { admit: () => assertWslDistroRunningForExec(distro, { fresh: true }) }
    )
    if (lookup) {
      const timer =
        hookDeadline === undefined
          ? undefined
          : setTimeout(() => controller?.abort(), hookDeadline - Date.now())
      try {
        await lookup
      } catch (error) {
        if (controller?.signal.aborted) {
          return null
        }
        console.warn(
          `[hooks] ${String(error)}; using WSL mount root ${wslAutomountRootFor(distro)}`
        )
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const root = wslAutomountRootFor(distro)
  return {
    distro,
    root,
    toShellPath: (path) =>
      windowsDrivePathToLinux(path, root) ?? parseWslPath(path)?.linuxPath ?? path
  }
}

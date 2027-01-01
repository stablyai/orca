// Import-free: workers load this through the WSL gate, and the full route pulls in SSH/orcad code.
export type RoutableGitOptions = {
  cwd: string
  wslDistro?: string
  /** Runs the host's Git even in a WSL-runtime project; the call site says why. */
  hostGit?: true
}

/** The distro a local folder's project runs Git in, or undefined for the host's Git. */
export type LocalGitRuntimeRouter = ((cwd: string) => string | undefined) & {
  /** True for a known folder of a pre-rollout repo, whose host Git is by design. */
  isLegacyGitFolder?: (cwd: string) => boolean
}

let router: LocalGitRuntimeRouter | null = null

/** Main installs the store-backed router once the profile loads; null in tests and other hosts. */
export function setLocalGitRuntimeRouter(next: LocalGitRuntimeRouter | null): void {
  router = next
}

export function installedLocalGitRuntimeRouter(): LocalGitRuntimeRouter | null {
  return router
}

/** True with the project-runtime Git router on, so callers can pick routing-aware paths only then. */
export function isLocalGitRuntimeRouterInstalled(): boolean {
  return router !== null
}

export const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/

export function routeLocalGitOptions<T extends RoutableGitOptions>(options: T): T {
  if (
    !router ||
    process.platform !== 'win32' ||
    options.wslDistro ||
    options.hostGit ||
    !WINDOWS_DRIVE_PATH.test(options.cwd)
  ) {
    return options
  }
  const wslDistro = router(options.cwd)
  return wslDistro ? { ...options, wslDistro } : options
}

/** The distro a local folder's Git runs in under the router, or undefined for the host's Git. */
export function localGitRuntimeDistro(cwd: string): string | undefined {
  return routeLocalGitOptions<RoutableGitOptions>({ cwd }).wslDistro
}

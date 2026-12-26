import { resolveWindowsPowerShellSpawnChain } from '../../providers/shell-launch/windows/powershell-executable'
import {
  isPotentialWindowsGitBashShell,
  resolveWindowsGitBashShellPath,
  warmGitBashAvailabilityCache,
  seedDefaultGitBashAvailability
} from '../../pty/shell-startup/git-bash'
import { powerShellFamilyOf } from '../../providers/shell-launch/windows/pwsh-install-candidates'
import type { WindowsPowerShellImplementation } from '../../providers/shell-launch/windows/powershell'
import {
  windowsDiscovery,
  pendingShellConfiguration,
  publishShellConfiguration
} from '../../worker-thread-child-process/windows-discovery'
import { win32 as pathWin32 } from 'node:path'
import { resolveEffectiveWindowsPowerShell } from '../../providers/shell-launch/windows/powershell'
import type { DiscoveryResult } from '../../worker-thread-child-process/worker-thread-child-process-protocol'
import {
  configureWindowsShellPathHydration,
  hydrateShellPath,
  mergePathSegments,
  type HydrationResult
} from './hydrate-shell-path'

// Later profile readers also retry, but bare Git reads PATH without asking for a shell.
const SELECTION_RETRY_DELAYS_MS = [1_000, 5_000, 30_000]

type WindowsShellPathHydrationOptions = {
  configure?: (
    shell: string | null | undefined,
    gitBashPath: string | null,
    fallbackShell: string | null
  ) => void
  hydrate?: () => Promise<HydrationResult>
  merge?: (segments: string[]) => string[]
  resolveGitBashPath?: (shell: string) => string | null
  resolvePowerShellChain?: (family: 'powershell.exe' | 'pwsh.exe') => string[]
  warn?: (error: unknown) => void
}

export function createWindowsShellPathHydration(options: WindowsShellPathHydrationOptions = {}) {
  const configure = options.configure ?? configureWindowsShellPathHydration
  const hydrate = options.hydrate ?? hydrateShellPath
  const merge = options.merge ?? mergePathSegments
  const warn =
    options.warn ??
    ((error: unknown) => {
      console.warn('[shell-path] Windows profile hydration failed; using inherited PATH:', error)
    })
  let generation = 0
  let ready = Promise.resolve()
  /** The request the configured shell answers; unset while that shell is unresolved. */
  let applied: string | undefined
  const worker =
    options.resolveGitBashPath || options.resolvePowerShellChain ? undefined : windowsDiscovery
  if (!worker && !options.resolveGitBashPath) {
    void warmGitBashAvailabilityCache()
  }

  const loadProfilePath = async (requestGeneration: number): Promise<void> => {
    if (requestGeneration !== generation) {
      return
    }
    try {
      const result = await hydrate()
      if (requestGeneration === generation && result.ok) {
        merge(result.segments)
      }
    } catch (error) {
      if (requestGeneration === generation) {
        warn(error)
      }
    }
  }

  const select = (
    requested: string | null | undefined,
    implementation: WindowsPowerShellImplementation | undefined,
    loadsProfilePath: boolean
  ): Promise<boolean> => {
    const shell = requested?.trim() || 'powershell.exe'
    const version = ++generation
    if (!worker) {
      const result = selectWindowsShell(
        { shell, implementation },
        options.resolveGitBashPath,
        options.resolvePowerShellChain
      )
      configure(result.shell, result.gitBashPath, result.fallback)
      return Promise.resolve(true)
    }
    const defaultBash = /^(git-bash|bash(?:\.exe)?)$/i.test(shell)
    if (!defaultBash) {
      void warmGitBashAvailabilityCache()
    }
    const request = `${shell}\0${implementation ?? ''}`
    if (!powerShellFamilyOf(shell) && !isPotentialWindowsGitBashShell(shell)) {
      return publishShellConfiguration(async () => {
        configure(shell, null, null)
        applied = request
        return true
      })
    }
    let failures = 0
    return publishShellConfiguration(async (signal) => {
      try {
        const result = await worker.query({ kind: 'shell', shell, implementation }, signal)
        if (version !== generation || result.kind !== 'shell') {
          return false
        }
        if (defaultBash) {
          seedDefaultGitBashAvailability(result.gitBashPath)
        }
        configure(result.shell, result.gitBashPath, result.fallback)
        applied = request
        if (failures > 0 && loadsProfilePath) {
          ready = Promise.resolve().then(() => loadProfilePath(version))
        }
        return true
      } catch (error) {
        if (version !== generation) {
          return false
        }
        if (failures === 0) {
          warn(error)
        }
        if (applied !== request) {
          // Leave the previous shell's PATH and login environment; readers wait for a retry to resolve this one.
          configure(shell, null, null)
          applied = undefined
        }
        const retryDelay = SELECTION_RETRY_DELAYS_MS[failures++]
        if (loadsProfilePath && retryDelay !== undefined) {
          setTimeout(() => {
            if (version === generation) {
              void pendingShellConfiguration()
            }
          }, retryDelay).unref?.()
        }
        return false
      }
    })
  }

  return {
    configure: (shell: string, implementation?: WindowsPowerShellImplementation) => {
      ready = select(shell, implementation, false).then(() => {})
    },
    hydrate: (shell: string, implementation?: WindowsPowerShellImplementation) => {
      const configured = select(shell, implementation, true)
      const requestGeneration = generation
      ready = configured.then((ok) => (ok ? loadProfilePath(requestGeneration) : undefined))
      return ready
    },
    whenReady: async () => {
      let pending = ready
      while (true) {
        await pending
        if (pending === ready) {
          return
        }
        pending = ready
      }
    }
  }
}

export function selectWindowsShell(
  { shell, implementation }: { shell: string; implementation?: WindowsPowerShellImplementation },
  resolveGitBashPath: (shell: string) => string | null = resolveWindowsGitBashShellPath,
  resolvePowerShellChain: (
    family: 'powershell.exe' | 'pwsh.exe'
  ) => string[] = resolveWindowsPowerShellSpawnChain
): Extract<DiscoveryResult, { kind: 'shell' }> {
  const family = resolveEffectiveWindowsPowerShell({
    shellFamily: powerShellFamilyOf(shell) ?? undefined,
    implementation,
    pwshAvailable: true
  })
  if (!family) {
    return { kind: 'shell', shell, gitBashPath: resolveGitBashPath(shell), fallback: null }
  }
  const [profile = 'cmd.exe', ...rest] = resolvePowerShellChain(family)
  const fallback = rest.find((candidate) =>
    /^(?:powershell|pwsh)\.exe$/i.test(pathWin32.basename(candidate))
  )
  return { kind: 'shell', shell: profile, gitBashPath: null, fallback: fallback ?? null }
}

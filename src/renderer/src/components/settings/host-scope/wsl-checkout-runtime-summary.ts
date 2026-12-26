import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveProjectExecutionRuntime,
  type ProjectExecutionRuntimeRepair
} from '../../../../../shared/execution-host/project-execution-runtime'
import {
  getWorkspaceRuntimePreference,
  normalizeProjectRuntimePreference,
  type ProjectGitRuntime
} from '../../../../../shared/execution-host/project-runtime-preference'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import type { Project } from '../../../../../shared/project/project-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export type WslCheckoutEffectiveRuntime =
  | { kind: 'wsl'; distro: string; git?: ProjectGitRuntime }
  | { kind: 'checking' }
  | {
      kind: 'undetermined'
      reason: 'unavailable' | 'conflict'
      repair?: ProjectExecutionRuntimeRepair
    }

export type WslCheckoutRuntimeSummary = {
  distro: string
  runtime: WslCheckoutEffectiveRuntime
}

export type ResolveWslCheckoutRuntimeSummaryArgs = {
  isLocalWindowsHost: boolean
  hostId: ExecutionHostId
  checkoutPath: string | null | undefined
  project: Pick<Project, 'id' | 'localWindowsRuntimePreference'> | null | undefined
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null | undefined
  capabilities?: {
    wslAvailable: boolean
    wslDistros: readonly string[]
    hostPlatform: NodeJS.Platform | null
    isLoading: boolean
    hasCached: boolean
  } | null
}

/** Resolve the WSL distro and effective project runtime for a local Windows WSL UNC checkout. */
export function resolveWslCheckoutRuntimeSummary(
  args: ResolveWslCheckoutRuntimeSummaryArgs
): WslCheckoutRuntimeSummary | null {
  if (!args.isLocalWindowsHost || args.hostId !== LOCAL_EXECUTION_HOST_ID || !args.checkoutPath) {
    return null
  }

  const wslPath = parseWslUncPath(args.checkoutPath)
  if (!wslPath) {
    return null
  }
  const { distro } = wslPath

  if (!args.project || !args.settings || !args.capabilities) {
    return { distro, runtime: { kind: 'undetermined', reason: 'unavailable' } }
  }

  const savedPreference = normalizeProjectRuntimePreference(
    args.project.localWindowsRuntimePreference
  )
  // UNC cwds still route Git and terminals into the path's distro, so a conflicting saved pin leaves no single runtime.
  if (
    savedPreference.kind === 'windows-host' ||
    (savedPreference.kind === 'wsl' &&
      savedPreference.distro.toLowerCase() !== distro.toLowerCase())
  ) {
    return { distro, runtime: { kind: 'undetermined', reason: 'conflict' } }
  }

  const { capabilities } = args
  if (capabilities.isLoading || (!capabilities.hasCached && capabilities.hostPlatform === null)) {
    return { distro, runtime: { kind: 'checking' } }
  }
  if (capabilities.hostPlatform !== 'win32') {
    return { distro, runtime: { kind: 'undetermined', reason: 'unavailable' } }
  }

  const matchedDistro = capabilities.wslDistros.find(
    (entry) => entry.toLowerCase() === distro.toLowerCase()
  )
  const preference = getWorkspaceRuntimePreference(
    args.project.localWindowsRuntimePreference !== undefined ? savedPreference : undefined,
    args.checkoutPath
  )
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: args.project.id,
    projectRuntimePreference: preference,
    globalWindowsRuntimeDefault: args.settings.localWindowsRuntimeDefault,
    wslAvailable: capabilities.wslAvailable,
    availableWslDistros: capabilities.wslDistros
  })

  if (resolution.status === 'resolved') {
    if (
      resolution.runtime.kind === 'wsl' &&
      resolution.runtime.distro.toLowerCase() === distro.toLowerCase()
    ) {
      return {
        distro,
        runtime: {
          kind: 'wsl',
          distro: matchedDistro ?? resolution.runtime.distro,
          ...(resolution.runtime.git ? { git: resolution.runtime.git } : {})
        }
      }
    }
    return { distro, runtime: { kind: 'undetermined', reason: 'conflict' } }
  }

  return {
    distro,
    runtime: {
      kind: 'undetermined',
      reason: 'unavailable',
      repair: resolution.repair
    }
  }
}

// The ask's saves, over injected store writes so each order and failure path is testable.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ProjectUpdateArgs } from '../../../../shared/project/project-types'
import {
  blockingGlobalConflicts,
  type AskProject,
  type AskRepo,
  type WslDriveRuntimeAskProject
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import {
  planGlobalSwitchToWindows,
  accountHoldReleaseReady,
  releaseAccountHold
} from '../../../../shared/wsl-move/wsl-drive-runtime-global-switch'

export type AskWriteDeps = {
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'localWindowsRuntimeDefault'
      | 'localAccountRuntime'
      | 'localAccountWslDistro'
      | 'wslDriveLegacyGitRepoIds'
      | 'wslDriveRuntimeAsk'
    >
  > | null
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates'],
    hostId: ExecutionHostId
  ) => Promise<boolean>
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<unknown>
  warn: (message: string, error?: unknown) => void
}

/** Pins first and stops at the first failed pin, so the default never flips over an unpinned project. */
export async function switchGlobalDefaultToWindows(
  deps: AskWriteDeps,
  askable: readonly WslDriveRuntimeAskProject[]
): Promise<boolean> {
  const conflicts = planGlobalSwitchToWindows(deps)?.conflicts ?? []
  // A conflict whose card was answered, or that has none, keeps its current WSL runtime like any other pin.
  const blocking = blockingGlobalConflicts(conflicts, askable, deps.settings)
  const pinConflicts = conflicts.filter((id) => !blocking.includes(id))
  const plan = planGlobalSwitchToWindows({ ...deps, pinConflicts })
  if (!plan || plan.conflicts.length > 0) {
    return false
  }
  try {
    for (const pin of plan.pins) {
      const saved = await deps.updateProject(
        pin.projectId,
        { localWindowsRuntimePreference: pin.preference },
        LOCAL_EXECUTION_HOST_ID
      )
      if (!saved) {
        return false
      }
    }
    // One write: the account target is held in the same save that flips the default.
    await deps.updateSettingsOrThrow(plan.settings)
    return true
  } catch (error) {
    deps.warn('[wsl-drive-runtime-ask] Switching the default runtime failed', error)
    return false
  }
}

/** Saves the explicit Windows runtime, then drops the stale legacy Git entry and any account hold no longer needed. */
export async function saveWindowsRuntime(deps: AskWriteDeps, projectId: string): Promise<boolean> {
  const saved = await deps.updateProject(
    projectId,
    { localWindowsRuntimePreference: { kind: 'windows-host' } },
    LOCAL_EXECUTION_HOST_ID
  )
  if (!saved) {
    return false
  }
  const repoIds = deps.projects.find((project) => project.id === projectId)?.sourceRepoIds ?? []
  const legacy = deps.settings?.wslDriveLegacyGitRepoIds ?? []
  const followUp: Partial<GlobalSettings> = {
    ...(legacy.some((id) => repoIds.includes(id))
      ? { wslDriveLegacyGitRepoIds: legacy.filter((id) => !repoIds.includes(id)) }
      : {}),
    // A workspace list still loading could hide a WSL project, and the release can't be undone.
    ...(accountHoldReleaseReady({ ...deps, sessionReady: true })
      ? releaseAccountHold({ ...deps, windowsProjectId: projectId })
      : null)
  }
  if (Object.keys(followUp).length > 0) {
    try {
      await deps.updateSettingsOrThrow(followUp)
    } catch (error) {
      // Harmless left behind: the router ignores a Windows project's entry, and the hold is retried on the next projects or settings change.
      deps.warn('[wsl-drive-runtime-ask] Follow-up settings save failed', error)
    }
  }
  return true
}

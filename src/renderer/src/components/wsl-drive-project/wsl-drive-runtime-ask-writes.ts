// The ask's saves, over injected store writes so each order and failure path is testable.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ProjectUpdateArgs } from '../../../../shared/project/project-types'
import type { AskProject, AskRepo } from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { planGlobalSwitchToWindows } from '../../../../shared/wsl-move/wsl-drive-runtime-global-switch'

export type AskWriteDeps = {
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
  settings: Pick<
    GlobalSettings,
    'localWindowsRuntimeDefault' | 'localAccountRuntime' | 'wslDriveLegacyGitRepoIds'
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
export async function switchGlobalDefaultToWindows(deps: AskWriteDeps): Promise<boolean> {
  const plan = planGlobalSwitchToWindows({
    projects: deps.projects,
    repos: deps.repos,
    worktreePathsByRepo: deps.worktreePathsByRepo,
    globalDefault: deps.settings?.localWindowsRuntimeDefault,
    localAccountRuntime: deps.settings?.localAccountRuntime
  })
  if (!plan) {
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

/** Saves the explicit Windows runtime, then drops the project's pre-rollout Git split, which no longer applies. */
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
  if (legacy.some((id) => repoIds.includes(id))) {
    try {
      await deps.updateSettingsOrThrow({
        wslDriveLegacyGitRepoIds: legacy.filter((id) => !repoIds.includes(id))
      })
    } catch (error) {
      // Harmless left behind: the router ignores a Windows-runtime project's entry.
      deps.warn('[wsl-drive-runtime-ask] Clearing the legacy Git entry failed', error)
    }
  }
  return true
}

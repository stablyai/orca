import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { LocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { deriveGlobalWindowsRuntimeDefaultFromLegacySettings } from '../../../../../../shared/execution-host/project-runtime-legacy-migration'
import { resolveProjectExecutionRuntime } from '../../../../../../shared/execution-host/project-execution-runtime'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'

/** The distro the host gives a chat moved into this worktree. Read as the host's Git options read
 *  it: the project's saved runtime, else the global default, never the worktree's path. A repo in a
 *  WSL share keeps its own distro when the runtime names another. Undefined: the runtime needs
 *  repair, so the host cannot place the chat there. */
export function worktreeMoveWslDistro(
  runtimeInputs: Pick<AppState, 'projects' | 'settings'>,
  worktreeId: string
): string | null | undefined {
  return worktreeMoveWslDistroFrom(
    { ...runtimeInputs, repos: useAppStore.getState().repos },
    worktreeId,
    getRendererAppPlatform(),
    getCachedLocalProjectRuntimeWslContext()
  )
}

export function worktreeMoveWslDistroFrom(
  state: Pick<AppState, 'projects' | 'settings' | 'repos'>,
  worktreeId: string,
  appPlatform: NodeJS.Platform,
  wslContext: LocalProjectRuntimeWslContext
): string | null | undefined {
  if (appPlatform !== 'win32') {
    return null
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = state.repos.find(
    (entry) => entry.id === repoId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
  )
  // The host finds the project by its source repos; with none it runs the repo's Git natively.
  const project = repo && state.projects.find((entry) => entry.sourceRepoIds.includes(repo.id))
  if (!repo || !project) {
    return null
  }
  const runtime = resolveProjectExecutionRuntime({
    appPlatform,
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault:
      state.settings?.localWindowsRuntimeDefault ??
      deriveGlobalWindowsRuntimeDefaultFromLegacySettings(state.settings).defaultRuntime,
    wslAvailable: wslContext.wslAvailable,
    availableWslDistros: wslContext.availableWslDistros
  })
  if (runtime.status === 'repair-required') {
    return undefined
  }
  if (runtime.runtime.kind !== 'wsl' || runtime.runtime.git === 'windows-host') {
    return null
  }
  const { distro } = runtime.runtime
  const pathDistro = parseWslUncPath(repo.path)?.distro
  return !pathDistro || pathDistro.toLowerCase() === distro.toLowerCase() ? distro : pathDistro
}

import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getPairedWebClientEnvironmentId } from '../../../app-shell/platform/paired-web-client-host'
import { selectWorkspaceRuntimeEnvironmentId } from '../../../lib/workspace/ownership/workspace-runtime-environment'
import {
  useProjectScopedRuntimeEnvironment,
  useProjectScopedRuntimeEnvironmentIds
} from './runtime-project-scope'

// Which surfaces sit behind a connection limited to shared projects: a row's own runtime, or on a
// web client the one server everything goes through.

/** This web client's server connection is limited to shared projects. */
export function useProjectScopedWebClient(): boolean {
  return useProjectScopedRuntimeEnvironment(useAppStore(getPairedWebClientEnvironmentId))
}

export function useProjectScopedWorkspace(worktreeId: string | null | undefined): boolean {
  const environmentId = useAppStore((state) =>
    worktreeId
      ? (selectWorkspaceRuntimeEnvironmentId(state, worktreeId) ??
        getPairedWebClientEnvironmentId(state))
      : null
  )
  return useProjectScopedRuntimeEnvironment(environmentId)
}

export function useProjectScopedRepo(repo: {
  connectionId?: string | null
  executionHostId?: string | null
}): boolean {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const paired = useAppStore(getPairedWebClientEnvironmentId)
  return useProjectScopedRuntimeEnvironment(host?.kind === 'runtime' ? host.environmentId : paired)
}

/** No project here can take a new workspace: this web client's server is limited to shared projects,
 *  or (a desktop paired to such servers) every project sits behind one. */
export function useNoProjectTakesNewWorkspaces(): boolean {
  const webClient = useProjectScopedWebClient()
  // '' is a project on this computer or SSH, which always can.
  const environmentIds = useAppStore(
    useShallow((state) =>
      state.repos.map((repo) => {
        const host = parseExecutionHostId(getRepoExecutionHostId(repo))
        return host?.kind === 'runtime' ? host.environmentId : ''
      })
    )
  )
  const scoped = useProjectScopedRuntimeEnvironmentIds(environmentIds)
  return webClient || (environmentIds.length > 0 && environmentIds.every((id) => scoped.has(id)))
}

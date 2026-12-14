import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

export type ArchiveProjectStore = Pick<
  RuntimeStore,
  'getRepo' | 'getProjects' | 'getProjectHostSetups'
>

export async function archiveProjectEnv(
  store: ArchiveProjectStore | undefined,
  repo: WorkspaceHookOwner,
  script: string
): Promise<Record<string, string>> {
  if (
    !store?.getProjects ||
    !store.getProjectHostSetups ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return {}
  }
  // A shared script and a local command can execute in one shell. Only inject into local-only commands.
  const authorized = () => {
    const current = store.getRepo(repo.id)
    const local = current?.hookSettings?.scripts.archive?.trim()
    const setup = store.getProjectHostSetups?.().find((entry) => entry.repoId === repo.id)
    return (
      setup?.hostId === LOCAL_EXECUTION_HOST_ID &&
      setup.path === repo.path &&
      current?.path === repo.path &&
      getRepoExecutionHostId(current) === LOCAL_EXECUTION_HOST_ID &&
      local === script &&
      resolveHookCommandSourcePolicy(current.hookSettings?.commandSourcePolicy, {
        hasLocalScript: true
      }) === 'local-only'
    )
  }
  if (!authorized()) {
    return {}
  }
  const { resolveProjectRuntimeContext } =
    await import('../runtime/project-context/project-runtime-context-resolver')
  const { env, project } = await resolveProjectRuntimeContext({
    store: {
      getRepo: store.getRepo.bind(store),
      getProjects: store.getProjects.bind(store),
      getProjectHostSetups: store.getProjectHostSetups.bind(store)
    },
    repoId: repo.id,
    principal: { kind: 'user-terminal' },
    stage: 'runtime',
    timeoutMs: 3500
  })
  if (!project) {
    return {}
  }
  if (
    !authorized() ||
    store.getProjectHostSetups().find((entry) => entry.repoId === repo.id)?.projectId !== project.id
  ) {
    throw new Error('Project or archive command changed. Review the settings and retry removal.')
  }
  return env
}

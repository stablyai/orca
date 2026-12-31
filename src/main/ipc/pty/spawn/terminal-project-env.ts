import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Store } from '../../../persistence/loading-store/store'
import {
  mergeProjectEnvDefaults,
  resolveProjectRuntimeContext
} from '../../../runtime/project-context/project-runtime-context-resolver'
import { workspaceSecretEnvToDelete } from '../../../runtime/project-context/workspace-secret-env'

function hasProjectSecretStoreMethods(
  store: unknown
): store is Pick<Store, 'getRepo' | 'getProjects' | 'getProjectHostSetups'> &
  Partial<Pick<Store, 'getFolderWorkspace' | 'getProjectGroups'>> {
  return (
    Boolean(store) &&
    typeof store === 'object' &&
    store !== null &&
    'getRepo' in store &&
    typeof store.getRepo === 'function' &&
    'getProjects' in store &&
    typeof store.getProjects === 'function' &&
    'getProjectHostSetups' in store &&
    typeof store.getProjectHostSetups === 'function' &&
    (!('getFolderWorkspace' in store) || typeof store.getFolderWorkspace === 'function') &&
    (!('getProjectGroups' in store) || typeof store.getProjectGroups === 'function')
  )
}

/** wsl.exe imports only the variables WSLENV names. */
function forwardProjectEnvToWsl(
  projectEnv: Record<string, string>,
  env: Record<string, string> | undefined
): void {
  if (!env) {
    return
  }
  // An unchecked name could carry WSLENV syntax, and a pane's own value may be host-only.
  const keys = Object.keys(projectEnv).filter(
    (key) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
      key.toUpperCase() !== 'WSLENV' &&
      env[key] === projectEnv[key]
  )
  if (keys.length > 0) {
    addWslEnvKeys(env, keys)
  }
}

export async function resolveTerminalProjectEnv(
  store: unknown,
  worktreeId: string | undefined
): Promise<{ env: Record<string, string>; envToDelete: readonly string[] }> {
  if (!worktreeId || !hasProjectSecretStoreMethods(store)) {
    return { env: {}, envToDelete: [] }
  }
  const scope = parseWorkspaceKey(physicalWorkspaceOf(worktreeId))
  if (scope) {
    return {
      env: {},
      envToDelete: workspaceSecretEnvToDelete(store, {
        workspaceId: worktreeId,
        workspaceKind: scope.type === 'folder' ? 'folder' : 'git-worktree',
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null
      })
    }
  }
  const { env, envToDelete } = await resolveProjectRuntimeContext({
    store,
    repoId: getRepoIdFromWorktreeId(worktreeId),
    principal: { kind: 'user-terminal' },
    stage: 'runtime',
    timeoutMs: 3_500
  })
  return { env, envToDelete }
}

/** Adds the project's own variables, which never replace ones the launch already set. */
export function injectTerminalProjectEnv(
  projectEnv: Record<string, string>,
  spawnOptions: { env?: Record<string, string> },
  env: Record<string, string>
): void {
  mergeProjectEnvDefaults(projectEnv, spawnOptions, env)
  if (process.platform === 'win32') {
    forwardProjectEnvToWsl(projectEnv, spawnOptions.env)
    forwardProjectEnvToWsl(projectEnv, env)
  }
}

import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { addWslEnvKeys, WSLENV_EXCLUDED_KEYS } from '#shared/shell/wsl/wsl-env'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { Store } from '../../persistence/loading-store/store'
import {
  mergeProjectEnvDefaults,
  resolveProjectRuntimeContext
} from '../../runtime/project-context/project-runtime-context-resolver'
import { workspaceSecretEnvToDelete } from '../../runtime/project-context/workspace-secret-env'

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

// An unchecked name could carry WSLENV syntax, and a pane's own value may be host-only.
function isForwardableWslEnvKey(
  key: string,
  requestedEnv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>
): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && env[key] === requestedEnv[key]
}

/** wsl.exe imports only the variables WSLENV names. */
function forwardProjectEnvToWsl(
  projectEnv: Record<string, string>,
  env: Record<string, string> | undefined
): void {
  if (!env) {
    return
  }
  const keys = Object.keys(projectEnv).filter(
    (key) => key.toUpperCase() !== 'WSLENV' && isForwardableWslEnvKey(key, projectEnv, env)
  )
  if (keys.length > 0) {
    addWslEnvKeys(env, keys)
  }
}

/** Lists allowed launch-request variables in WSLENV with /u so WSL does not pass them back to Windows. */
export function forwardLaunchEnvToWsl(
  requestedEnv: Readonly<Record<string, string>>,
  env: Record<string, string>,
  launch?: {
    agent?: string
    agentEnv?: Readonly<Record<string, string>>
  }
): void {
  const claudeAgentEnv =
    launch?.agent === 'claude' || launch?.agent === 'claude-agent-teams'
      ? launch.agentEnv
      : undefined
  const keys = Object.keys(requestedEnv)
    .filter((key) => {
      const upper = key.toUpperCase()
      if (
        WSLENV_EXCLUDED_KEYS.has(upper) ||
        upper.startsWith('ORCA_') ||
        !isForwardableWslEnvKey(key, requestedEnv, env)
      ) {
        return false
      }
      // Orca's updater override would also stop Claude plugin updates in WSL; forward only the user's own value.
      if (claudeAgentEnv && upper === 'DISABLE_AUTOUPDATER') {
        return readEnvironmentVariable(claudeAgentEnv, key) === env[key]
      }
      return true
    })
    .map((key) => `${key}/u`)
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

import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { Store } from '../../../persistence/loading-store/store'
import {
  mergeProjectEnvDefaults,
  resolveProjectRuntimeContext
} from '../../../runtime/project-context/project-runtime-context-resolver'

function hasProjectSecretStoreMethods(
  store: unknown
): store is Pick<Store, 'getRepo' | 'getProjects' | 'getProjectHostSetups'> {
  return (
    Boolean(store) &&
    typeof store === 'object' &&
    store !== null &&
    'getRepo' in store &&
    typeof store.getRepo === 'function' &&
    'getProjects' in store &&
    typeof store.getProjects === 'function' &&
    'getProjectHostSetups' in store &&
    typeof store.getProjectHostSetups === 'function'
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
    (key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && env[key] === projectEnv[key]
  )
  if (keys.length > 0) {
    addWslEnvKeys(env, keys)
  }
}

export async function resolveTerminalProjectEnv(
  store: unknown,
  worktreeId: string | undefined
): Promise<Record<string, string>> {
  if (!worktreeId || !hasProjectSecretStoreMethods(store)) {
    return {}
  }
  const { env } = await resolveProjectRuntimeContext({
    store,
    repoId: getRepoIdFromWorktreeId(worktreeId),
    principal: { kind: 'user-terminal' },
    stage: 'runtime',
    timeoutMs: 3_500
  })
  return env
}

/** Adds the project's own variables, which never replace ones the launch already set. */
export function injectTerminalProjectEnv(
  projectEnv: Record<string, string>,
  spawnOptions: { env?: Record<string, string> },
  env: Record<string, string>
): void {
  if (process.platform !== 'win32') {
    mergeProjectEnvDefaults(projectEnv, spawnOptions, env)
    return
  }
  // Exclude the control variable before merging: its value is itself a forwarding list.
  const defaults = Object.fromEntries(
    Object.entries(projectEnv).filter(([key]) => key.toUpperCase() !== 'WSLENV')
  )
  mergeProjectEnvDefaults(defaults, spawnOptions, env)
  forwardProjectEnvToWsl(defaults, spawnOptions.env)
  forwardProjectEnvToWsl(defaults, env)
}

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

export async function injectTerminalProjectEnv(args: {
  store: unknown
  worktreeId: string | undefined
  cwd?: string
  principal?: { kind: 'user-terminal' } | { kind: 'agent' }
  spawnOptions: { env?: Record<string, string> }
  env: Record<string, string> | undefined
}): Promise<void> {
  if (!args.worktreeId || !hasProjectSecretStoreMethods(args.store)) {
    return
  }
  const repoId = getRepoIdFromWorktreeId(args.worktreeId)
  const { env: projectEnv } = await resolveProjectRuntimeContext({
    store: args.store,
    repoId,
    cwd: args.cwd,
    principal: args.principal ?? { kind: 'user-terminal' },
    stage: 'runtime',
    timeoutMs: 3_500
  })
  mergeProjectEnvDefaults(projectEnv, args.spawnOptions, args.env)
}

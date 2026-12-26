import type { ProjectRuntimeResolutionStore } from '../execution-host/local-project-runtime-resolution'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type RegisteredWorktreeRootStore = Pick<
  RuntimeStore,
  'getRepos' | 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'
> &
  Pick<ProjectRuntimeResolutionStore, 'getProjects' | 'getSettings'>

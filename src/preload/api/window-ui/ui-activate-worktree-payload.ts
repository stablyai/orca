import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from '../../../shared/worktree/creation/launch-types'

export type UiActivateWorktreePayload = {
  requestId?: string
  repoId?: string
  worktreeId: string
  executionHostId?: ExecutionHostId
  tabId?: string
  setup?: WorktreeSetupLaunch
  startup?: WorktreeStartupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  providesInitialSurface?: boolean
}

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from '../../../shared/worktree/creation/launch-types'

export type UiActivateWorktreePayload = {
  repoId?: string
  worktreeId: string
  executionHostId?: ExecutionHostId
  allowRuntimeEnvironment?: true
  tabId?: string
  portUrl?: string
  revealFolderPath?: string
  setup?: WorktreeSetupLaunch
  startup?: WorktreeStartupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  providesInitialSurface?: boolean
}

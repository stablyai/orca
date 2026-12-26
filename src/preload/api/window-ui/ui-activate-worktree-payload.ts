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
  /** With `tabId`, a group room's: the post to scroll to there. */
  groupPostId?: string
  leafId?: string
  portUrl?: string
  revealFolderPath?: string
  setup?: WorktreeSetupLaunch
  startup?: WorktreeStartupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  providesInitialSurface?: boolean
  /** It just moved here: scroll to it, but open no folded heading. */
  keepFolds?: boolean
}

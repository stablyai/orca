import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../../../../../shared/worktree/creation/launch-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import type { IssueCommandLaunch } from '@/lib/workspace/activation/initial-surface/worktree-setup-issue-command-queue'

export type WorktreeActivationSurfaceSelection = {
  /** The create picker's selection; null means Blank Terminal. */
  agent?: TuiAgent | null
  /** A navigation caller is about to open its own editor, diff, or other non-terminal surface. */
  providesInitialSurface?: boolean
  /** Select an already live surface without waking other sessions or steering a paired desktop. */
  existingTabOnly?: boolean
  /** Set only where the user deliberately opened this existing workspace; absent keeps the shell seed. */
  navigationIntent?: 'user-open'
}

export type WorktreeActivationOptions = WorktreeActivationSurfaceSelection & {
  worktreeCreationId?: string
  startup?: WorktreeStartupPayload
  initialCwd?: string
  setup?: WorktreeSetupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  issueCommand?: IssueCommandLaunch
  sidebarRevealBehavior?: PendingSidebarWorktreeReveal['behavior']
  notifyHostRuntime?: boolean
  revealInSidebar?: boolean
  /** Reveal without opening a folded heading. */
  keepFolds?: boolean
  /** Explicit request to see the workspace in the list: leave the activity view once activation commits. */
  showWorkspaceList?: boolean
  executionHostId?: ExecutionHostId
  runtimeEnvironmentId?: string | null
  backendStartupTerminalSpawned?: boolean
  /** Install a preserved fallback startup beside setup/default terminals already seeded. */
  createNewTerminalForStartup?: boolean
  /** Keep sidebar filters intact when navigating to a hidden target. */
  clearSidebarFilters?: boolean
  /** Main already routed this activation to the owning window; skip renderer ownership re-routing (F7). */
  fromOwnerRouting?: boolean
}

/** Create-time only: an agent selection suppresses the shell its own surface will replace. */
export function activationProvidesInitialSurface(
  selection?: WorktreeActivationSurfaceSelection
): boolean {
  return (
    selection?.existingTabOnly === true ||
    selection?.providesInitialSurface === true ||
    selection?.agent != null
  )
}

/** A deliberate user open with no surface choice: an empty workspace gets the user's default surface. */
export function activationSeedsUserDefaultSurface(
  selection?: WorktreeActivationSurfaceSelection
): boolean {
  return (
    selection?.navigationIntent === 'user-open' &&
    selection.agent === undefined &&
    selection.providesInitialSurface !== true
  )
}

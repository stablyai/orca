import type { WorktreeSetupLaunch } from '../../../../../shared/worktree/creation/launch-types'
import { toast } from 'sonner'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import type { WorktreeStartupPayload } from '../creation/worktree-startup-payload'
import type { WorktreeActivationSurfaceSelection } from './worktree-activation-surface-selection'
import { agentLaunchPaneNoticeText } from '@/components/terminal-pane/launch-outcome/agent-launch-pane-notice-text'

export type ActivateAndRevealResult = {
  primaryTabId: string | null
  startupAccepted?: boolean
}

export type WorkspaceActivationOutcome =
  | { opened: ActivateAndRevealResult }
  | {
      refused:
        | { reason: 'workspace-missing'; failureNotified: false }
        | { reason: 'path-blocked'; failureNotified: true }
        | { reason: 'owned-by-other-window'; failureNotified: true }
    }

export type WorkspaceRevealOptions = WorktreeActivationSurfaceSelection & {
  executionHostId?: ExecutionHostId
  sidebarRevealBehavior?: PendingSidebarWorktreeReveal['behavior']
  revealInSidebar?: boolean
  /** Reveal without opening a folded heading. */
  keepFolds?: boolean
  showWorkspaceList?: boolean
  clearSidebarFilters?: boolean
  /** Main already routed this activation to the owning window; skip renderer ownership re-routing (F7). */
  fromOwnerRouting?: boolean
}

export type FolderWorkspaceActivationOptions = Omit<
  WorkspaceRevealOptions,
  'clearSidebarFilters'
> & {
  setup?: WorktreeSetupLaunch
  backendStartupTerminalSpawned?: boolean
  startup?: WorktreeStartupPayload
  runtimeEnvironmentId?: string | null
}

/** Navigation can be delegated. Local follow-up actions still require an opened workspace. */
export function workspaceNavigationRequested(outcome: WorkspaceActivationOutcome): boolean {
  return 'opened' in outcome || outcome.refused.reason === 'owned-by-other-window'
}

export function workspaceActivationResult(
  outcome: WorkspaceActivationOutcome
): ActivateAndRevealResult | false {
  return 'opened' in outcome ? outcome.opened : false
}

export function reportAgentWorkspaceActivation(
  outcome: WorkspaceActivationOutcome,
  agent: TuiAgent,
  failureMessage?: string
): boolean {
  if ('opened' in outcome) {
    return true
  }
  if (!outcome.refused.failureNotified) {
    toast.error(
      failureMessage ??
        agentLaunchPaneNoticeText({ kind: 'not-started', code: 'worktree_not_found' }, agent)
    )
  }
  return false
}

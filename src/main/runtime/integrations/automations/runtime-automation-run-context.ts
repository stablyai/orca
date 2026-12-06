import type { AutomationDestination } from '../../../../shared/automations/ownership/automation-owner-precondition'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type {
  AutomationCreateInput,
  AutomationUpdateInput,
  AutomationWorkspaceMode
} from '../../../../shared/automations/automation-definition'
import type { Repo } from '../../../../shared/repository/repo-types'

export function assertAutomationRunContextMatchesTarget(
  runContext:
    | RuntimeAutomationCreateInput['runContext']
    | RuntimeAutomationUpdateInput['runContext'],
  repo: Repo | null
): void {
  if (!runContext || !repo) {
    return
  }
  if (runContext.repoId !== repo.id || runContext.path !== repo.path) {
    throw new Error('Automation project does not match its run context.')
  }
}

/** How the automation's run sessions behave: reused, and when they close. */
export function automationSessionFields(
  input: Pick<RuntimeAutomationCreateInput, 'reuseSession' | 'runSessionClose'>
): Pick<AutomationCreateInput, 'reuseSession' | 'runSessionClose'> {
  return { reuseSession: input.reuseSession, runSessionClose: input.runSessionClose }
}

export type RuntimeAutomationTargetResolvers = {
  showRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  showManagedWorktree: (
    selector: string,
    hostId?: ExecutionHostId
  ) => Promise<Pick<Worktree, 'id' | 'repoId' | 'path' | 'hostId'>>
}

export type RuntimeAutomationCreateInput = Omit<
  AutomationCreateInput,
  'projectId' | 'workspaceId' | 'workspaceMode' | 'timezone'
> & {
  repo?: string
  workspace?: string
  workspaceMode?: AutomationWorkspaceMode
  timezone?: string
  destination?: AutomationDestination
}

export type RuntimeAutomationUpdateInput = Omit<
  AutomationUpdateInput,
  'projectId' | 'workspaceId'
> & {
  repo?: string
  workspace?: string
}

export type RuntimeAutomationTargetInput = Pick<
  RuntimeAutomationCreateInput,
  'repo' | 'workspace' | 'workspaceMode' | 'runContext'
>

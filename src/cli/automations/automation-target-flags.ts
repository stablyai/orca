import {
  buildWorkspaceRunContext,
  type WorkspaceRunContext
} from '../../shared/work-items/task-source-context'
import type { ProjectHostSetup } from '../../shared/project/project-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import {
  assertWorkspaceTargetFlagsCompatible,
  hasWorkspaceProjectTarget,
  resolveProjectCreateTarget
} from '../workspaces/worktree-project-target'

/** The target an automation's flags name; empty when none does. */
export async function getExplicitTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<CommandHandler>[0]['client']
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  assertWorkspaceTargetFlagsCompatible(flags)
  // A present-but-empty --repo/--workspace (an unset variable) must fail, not silently retarget the caller's workspace.
  const repo = getPresentStringFlag(flags, 'repo')
  const workspaceFlag = getPresentStringFlag(flags, 'workspace')
  if (repo && workspaceFlag) {
    throw new RuntimeClientError('invalid_argument', 'Use either --repo or --workspace, not both.')
  }
  if (hasWorkspaceProjectTarget(flags) && workspaceFlag) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --workspace or project target flags, not both.'
    )
  }
  const projectTarget = await resolveProjectCreateTarget(flags, client)
  if (projectTarget) {
    return {
      repo: projectTarget.repoSelector,
      runContext: buildAutomationRunContextFromSetup(projectTarget.setup)
    }
  }
  const workspace = await getOptionalWorktreeSelector(flags, 'workspace', cwd, client)
  return { repo, workspace }
}

import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'

export async function resolveDefaultTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<typeof getExplicitTarget>[2]
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  const target = await getExplicitTarget(flags, cwd, client)
  if (target.repo || target.workspace || client.isRemote) {
    return target
  }
  try {
    return { workspace: await resolveCurrentWorktreeSelector(cwd, client, 'workspace') }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'selector_ambiguous') {
      throw error
    }
    return {}
  }
}

function buildAutomationRunContextFromSetup(setup: ProjectHostSetup): WorkspaceRunContext {
  const runContext = buildWorkspaceRunContext({
    projectId: setup.projectId,
    hostId: setup.hostId,
    projectHostSetupId: setup.id,
    repoId: setup.repoId,
    path: setup.path
  })
  if (!runContext) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project host setup is missing automation run context fields: ${setup.id}`
    )
  }
  return runContext
}

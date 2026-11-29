import type { TaskWorkspacePlan } from '../../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { getOptionalStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'

export function readWorkerTaskWorkspace(flags: Map<string, string | boolean>) {
  const scope = getOptionalStringFlag(flags, 'task-scope')
  if (
    !scope &&
    !['preview', 'delivery', 'task-reference', 'group', 'task-folder'].some((flag) =>
      flags.has(flag)
    )
  ) {
    return undefined
  }
  if (scope !== 'folder' && scope !== 'repo') {
    throw new RuntimeClientError('invalid_argument', 'Set --task-scope to folder or repo.')
  }
  const forbidden = ['on', 'terminal', 'task', 'retry-of'].find((flag) => flags.has(flag))
  if (forbidden) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${forbidden} cannot be used with --task-scope.`
    )
  }
  return {
    scope,
    delivery: getRequiredStringFlag(flags, 'delivery'),
    reference: getOptionalStringFlag(flags, 'task-reference'),
    group: getOptionalStringFlag(flags, 'group'),
    folder: getOptionalStringFlag(flags, 'task-folder')
  }
}

export function formatTaskWorkspacePlan(plan: TaskWorkspacePlan): string {
  const { group, folder, workspace } = plan
  return [
    `Group: ${group.name} (${group.id}, ${group.hostId})`,
    `Task Folder: ${folder.name} (${folder.selector})`,
    workspace.kind === 'new-child'
      ? `Execution workspace: New ${workspace.repoName} worktree (id:${workspace.repoId}) under ${workspace.parent}`
      : `Execution workspace: ${workspace.name} (${workspace.selector})`,
    plan.action === 'continue'
      ? `Worker: ${['ready', 'starting', 'succeeded'].includes(plan.state) ? 'Continue ' : ''}dispatch:${plan.dispatchId} (${plan.state})`
      : 'Worker: Start',
    ...(plan.action === 'continue' && plan.lastError ? [`Worker error: ${plan.lastError}`] : [])
  ].join('\n')
}

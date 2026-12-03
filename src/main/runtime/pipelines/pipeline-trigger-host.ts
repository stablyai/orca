import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isPipelineV3TriggerTarget } from '../../../shared/pipelines/pipeline-trigger-contract'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { PipelineTriggerAdmissionPort } from './pipeline-trigger-admission'
import type { PipelineTriggerJournalPort } from './pipeline-trigger-journal'
import type { PipelineStorePort } from './pipeline-store-port'
import { lookupWorkflowTrigger, startWorkflowTrigger } from './v3/workflow-trigger-command'

export function pipelineTriggerRepo(runtime: OrcaRuntimeService, projectId: string): Repo | null {
  const store = runtime.requireStore()
  const [repo, duplicate] = store
    .getRepos()
    .filter((entry) => entry.id === projectId && getRepoExecutionHostId(entry) === 'local')
  if (!repo || duplicate || isFolderRepo(repo) || isWslUncPath(repo.path)) {
    return null
  }
  try {
    return getLocalProjectWorktreeGitOptions(store, repo).wslDistro ? null : repo
  } catch {
    return null
  }
}

export function pipelineTriggerHost(
  runtime: OrcaRuntimeService,
  repo: Repo
): PipelineTriggerAdmissionPort | null {
  // A host without the assembled worker group cannot dispatch a trigger.
  const store: PipelineStorePort & { triggerAdmissions?: PipelineTriggerJournalPort } =
    runtime.pipelineRuntime.store
  if (!store.triggerAdmissions) {
    return null
  }
  return {
    journal: store.triggerAdmissions,
    project: { addedAt: repo.addedAt, path: repo.path },
    start: async ({ target }, admissionId, authorize) => {
      if (isPipelineV3TriggerTarget(target)) {
        return await startWorkflowTrigger(runtime, repo, target, admissionId, () => {
          const current = pipelineTriggerRepo(runtime, repo.id)
          return current?.addedAt === repo.addedAt && current.path === repo.path
            ? authorize()
            : 'unsupported_host'
        })
      }
      const created = await runtime.createManagedWorktree({
        repoSelector: { selector: `id:${target.definition.projectId}`, hostId: 'local' },
        name: `workflow-${admissionId.slice('trigger:'.length, 'trigger:'.length + 12)}`,
        creationId: admissionId,
        pipeline: { profile: target.definition, task: target.inputs.task },
        setupDecision: 'skip',
        activate: false,
        navigation: 'caller'
      })
      return created.worktree?.pipeline?.runId
    },
    lookup: async ({ target }, runId, admissionId) => {
      if (isPipelineV3TriggerTarget(target)) {
        return await lookupWorkflowTrigger(runtime, target, runId, admissionId)
      }
      if (!(await store.hasV2(runId))) {
        return false
      }
      const run = await store.getV2(runId)
      return (
        run.workspace.hostId === 'local' &&
        run.workspace.projectId === target.definition.projectId &&
        run.definition.id === target.definition.id &&
        run.definition.version === target.definition.version &&
        run.definitionDigest === target.definition.digest &&
        run.task === target.inputs.task
      )
    }
  }
}

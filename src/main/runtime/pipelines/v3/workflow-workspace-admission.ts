import type { WorkflowWorkspaceStart } from '../../../../shared/pipelines/pipeline-contracts'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkflowWorkspaceAttempt } from './workflow-workspace-creation-journal'

export type WorkflowWorkspaceCreateAuthority = (
  input: WorkflowWorkspaceStart,
  projectId: string
) => Promise<{
  assertCaller: () => void
  preflight: () => Promise<void>
  start: (worktree: Worktree, requestId: string) => Promise<{ runId: string }>
}>

export type WorkflowWorkspaceHost = Pick<
  OrcaRuntimeService,
  | 'pipelineRuntime'
  | 'showManagedWorktree'
  | 'waitForSetupTerminalCompletion'
  | 'requireStore'
  | 'getRuntimeId'
  | 'invalidateResolvedWorktreeCache'
  | 'notifyWorktreesChanged'
>
type LaunchResult = NonNullable<CreateWorktreeResult['workflowLaunch']>
export function trackAttempt(
  host: WorkflowWorkspaceHost,
  id: string,
  digest: string,
  initial: WorkflowWorkspaceAttempt
) {
  let attempt = initial
  return {
    get: () => attempt,
    async update(next: WorkflowWorkspaceAttempt) {
      await host.pipelineRuntime.store.workflowWorkspaceCreations.update(id, digest, attempt, next)
      attempt = next
    }
  }
}
export type TrackedAttempt = ReturnType<typeof trackAttempt>
type Launch = Awaited<ReturnType<WorkflowWorkspaceCreateAuthority>>

export function assertBoundWorkspace(
  repo: Repo,
  attempt: WorkflowWorkspaceAttempt,
  worktree: Worktree
): void {
  if (
    worktree.repoId !== repo.id ||
    !worktree.instanceId ||
    worktree.isArchived ||
    (worktree.hostId && worktree.hostId !== 'local') ||
    ('workspace' in attempt &&
      (worktree.instanceId !== attempt.workspace.instanceId ||
        worktree.id !== attempt.workspace.id))
  ) {
    throw new Error('pipeline_workspace_instance_changed')
  }
}

export async function readBoundWorkspace(
  host: WorkflowWorkspaceHost,
  repo: Repo,
  attempt: WorkflowWorkspaceAttempt
) {
  if (!('workspace' in attempt)) {
    throw new Error('pipeline_create_reconciliation_required')
  }
  const worktree = await host.showManagedWorktree(`id:${attempt.workspace.id}`, 'local')
  assertBoundWorkspace(repo, attempt, worktree)
  return worktree
}

async function associate(
  host: WorkflowWorkspaceHost,
  repo: Repo,
  worktree: Worktree,
  { key, digest }: WorkflowRunPin,
  runId: string
): Promise<LaunchResult> {
  if (
    worktree.pipeline &&
    (worktree.pipeline.runId !== runId ||
      worktree.pipeline.engineVersion !== 3 ||
      worktree.pipeline.digest !== digest)
  ) {
    throw new Error('pipeline_workspace_already_bound')
  }
  const store = host.requireStore()
  if (!worktree.pipeline) {
    const pipeline = {
      engineVersion: 3 as const,
      runId,
      projectId: repo.id,
      profileId: key.id,
      version: String(key.version),
      digest
    }
    store.setWorktreeMeta(hostWorktreeTargetForRepo(worktree.id, repo), { pipeline })
    worktree.pipeline = pipeline
    host.invalidateResolvedWorktreeCache()
    host.notifyWorktreesChanged(repo.id, { invalidateGitScans: false })
  }
  await store.flushPendingOrThrowAsync?.()
  return { state: 'started', runId }
}

export async function observeSetup(host: WorkflowWorkspaceHost, tracked: TrackedAttempt) {
  const attempt = tracked.get()
  if (attempt.state !== 'waiting_setup') {
    return
  }
  const { terminal, workspace } = attempt
  const setup = await host
    .waitForSetupTerminalCompletion(terminal, AbortSignal.timeout(120_000))
    .catch(() => null)
  if (setup?.exitCode === 0) {
    await tracked.update({ state: 'ready', workspace })
  } else if (setup?.exitCode != null) {
    await tracked.update({
      state: 'setup_failed',
      workspace,
      reason: `pipeline_create_setup_exit ${setup.exitCode}`
    })
  } else {
    await tracked.update({
      state: 'setup_unknown',
      workspace,
      reason: 'pipeline_create_setup_unconfirmed'
    })
  }
}

export async function admitWorkflow(
  host: WorkflowWorkspaceHost,
  repo: Repo,
  result: CreateWorktreeResult,
  tracked: TrackedAttempt,
  release: WorkflowRunPin,
  id: string,
  launch?: Launch
): Promise<CreateWorktreeResult> {
  await observeSetup(host, tracked)
  const { worktree } = result
  const attempt = tracked.get()
  const finish = (workflowLaunch: LaunchResult) => ({ ...result, workflowLaunch })
  if (attempt.state === 'setup_failed' || attempt.state === 'setup_unknown') {
    return finish({ state: attempt.state, reason: attempt.reason })
  }
  if (attempt.state !== 'ready' && attempt.state !== 'started') {
    return finish({ state: 'setup_unknown', reason: 'pipeline_create_setup_unconfirmed' })
  }
  try {
    if (attempt.state === 'started') {
      return finish(await associate(host, repo, worktree, release, attempt.runId))
    }
    if (!launch || worktree.pipeline) {
      throw new Error('pipeline_workspace_already_bound')
    }
    const { runId } = await launch.start(worktree, `workspace-create:${id}`)
    await tracked.update({ state: 'started', workspace: attempt.workspace, runId })
    return finish(await associate(host, repo, worktree, release, runId))
  } catch (error) {
    return finish({ state: 'start_unconfirmed', reason: workflowCreationError(error) })
  }
}

export function workflowCreationError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

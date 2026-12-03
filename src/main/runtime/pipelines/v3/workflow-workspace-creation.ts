import type { WorkflowWorkspaceStart } from '../../../../shared/pipelines/pipeline-contracts'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeManagedWorktreeCreateArgs } from '../../workspaces/creation/runtime-managed-worktree-create-types'
import { suppressPipelineStartup } from '../pipeline-creation-startup'

import {
  admitWorkflow,
  assertBoundWorkspace,
  observeSetup,
  readBoundWorkspace,
  trackAttempt,
  workflowCreationError,
  type TrackedAttempt,
  type WorkflowWorkspaceCreateAuthority,
  type WorkflowWorkspaceHost as Host
} from './workflow-workspace-admission'

export type WorkflowCreationLifecycle = {
  bind: (worktree: Worktree) => Promise<void>
  finish: (result: CreateWorktreeResult) => Promise<CreateWorktreeResult>
}

const activeCreates = new WeakMap<Host, Set<string>>()

async function withWorkflowCreation<T>(host: Host, id: string, run: () => Promise<T>): Promise<T> {
  const active = activeCreates.get(host) ?? new Set<string>()
  activeCreates.set(host, active)
  if (active.has(id)) {
    throw new Error('pipeline_create_attempt_in_progress')
  }
  active.add(id)
  try {
    return await run()
  } finally {
    active.delete(id)
  }
}

function recordSetup(result: CreateWorktreeResult, tracked: TrackedAttempt) {
  const attempt = tracked.get()
  if (attempt.state !== 'preparing') {
    throw new Error('pipeline_create_attempt_changed')
  }
  const { workspace } = attempt
  const setup = result.setupReceipt
  if (result.setupTrustMismatch || setup?.state === 'spawn_failed') {
    return tracked.update({
      state: 'setup_failed',
      workspace,
      reason: result.setupTrustMismatch
        ? 'pipeline_create_setup_approval_changed'
        : 'pipeline_create_setup_spawn_failed'
    })
  }
  if (setup?.state === 'running') {
    return tracked.update(
      setup.terminalHandle
        ? { state: 'waiting_setup', workspace, terminal: setup.terminalHandle }
        : { state: 'setup_unknown', workspace, reason: 'pipeline_create_setup_unconfirmed' }
    )
  }
  return tracked.update({ state: 'ready', workspace })
}

export async function createWorkflowWorkspace(
  host: Host,
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  pipeline: WorkflowWorkspaceStart,
  create: (
    request: RuntimeManagedWorktreeCreateArgs,
    lifecycle: WorkflowCreationLifecycle
  ) => Promise<CreateWorktreeResult>
): Promise<CreateWorktreeResult> {
  const authorize = args.workflowCreateAuthority
  if (!authorize) {
    throw new Error('permission_denied')
  }
  if (isFolderRepo(repo) || getRepoExecutionHostId(repo) !== 'local' || isWslUncPath(repo.path)) {
    throw new Error('pipeline_local_git_only')
  }
  const id = workflowId.parse(args.creationId)
  return withWorkflowCreation(host, id, async () => {
    const launch = await authorize(pipeline, repo.id)
    const journal = host.pipelineRuntime.store.workflowWorkspaceCreations
    const {
      name,
      nameWasGenerated,
      baseBranch,
      compareBaseRef,
      branchNameOverride,
      branchIntent,
      sparseCheckout,
      setupDecision,
      runHooks,
      approvedSetupHash,
      approvedSetupHashes
    } = args
    const digest = pipelineV2Fingerprint({
      repo: repo.id,
      pipeline,
      name,
      nameWasGenerated,
      baseBranch,
      compareBaseRef,
      branchNameOverride,
      branchIntent,
      sparseCheckout,
      setupDecision,
      runHooks,
      approvedSetupHash,
      approvedSetupHashes
    })
    const prior = await journal.read(id, digest)
    const tracked = trackAttempt(host, id, digest, prior ?? { state: 'reserved' })
    const admit = (result: CreateWorktreeResult) =>
      admitWorkflow(host, repo, result, tracked, pipeline.release, id, launch)
    if (prior) {
      return admit({ worktree: await readBoundWorkspace(host, repo, prior) })
    }
    await launch.preflight()
    let created: Worktree | undefined
    try {
      return await create(
        {
          ...suppressPipelineStartup(args, pipeline, id),
          async beforeWorkflowCheckout() {
            launch.assertCaller()
            if (!(await journal.reserve(id, digest, pipeline))) {
              throw new Error('pipeline_create_attempt_in_progress')
            }
          }
        },
        {
          async bind(worktree) {
            created = worktree
            if (!worktree.instanceId) {
              throw new Error('pipeline_workspace_instance_changed')
            }
            await host.requireStore().flushPendingOrThrowAsync?.()
            await tracked.update({
              state: 'preparing',
              workspace: { id: worktree.id, instanceId: worktree.instanceId }
            })
          },
          async finish(result) {
            await recordSetup(result, tracked)
            return admit(result)
          }
        }
      )
    } catch (error) {
      if (!created) {
        throw error
      }
      const { state } = tracked.get()
      return {
        worktree: created,
        workflowLaunch: {
          state: state === 'ready' || state === 'started' ? 'start_unconfirmed' : 'setup_unknown',
          reason: workflowCreationError(error)
        }
      }
    }
  })
}

export async function recoverWorkflowWorkspace(
  host: Host,
  repo: Repo,
  worktree: Worktree & { instanceId: string },
  options: { creationId: string; setupConfirmed?: boolean },
  authorize: WorkflowWorkspaceCreateAuthority
): Promise<CreateWorktreeResult> {
  const id = options.creationId
  if (worktree.workflowCreationId !== id) {
    throw new Error('pipeline_workspace_instance_changed')
  }
  return withWorkflowCreation(host, id, async () => {
    const record = await host.pipelineRuntime.store.workflowWorkspaceCreations.record(id)
    if (!record || record.release.key.projectId !== repo.id) {
      throw new Error('pipeline_creation_snapshot_missing')
    }
    assertBoundWorkspace(repo, record.attempt, worktree)
    await host.requireStore().flushPendingOrThrowAsync?.()
    const tracked = trackAttempt(host, id, record.digest, record.attempt)
    const start =
      record.inputs &&
      (await authorize(
        {
          inputs: record.inputs,
          release: record.release,
          expectedRuntimeId: host.getRuntimeId()
        },
        repo.id
      ))
    await observeSetup(host, tracked)
    const attempt = tracked.get()
    if (options.setupConfirmed && attempt.state !== 'started' && attempt.state !== 'ready') {
      await tracked.update({
        state: 'ready',
        workspace: { id: worktree.id, instanceId: worktree.instanceId }
      })
    }
    return admitWorkflow(host, repo, { worktree }, tracked, record.release, id, start)
  })
}

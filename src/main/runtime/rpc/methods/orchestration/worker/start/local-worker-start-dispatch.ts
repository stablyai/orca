import {
  assertWorkspaceWorkerAdmission,
  withWorkspaceWorkerLifecycle
} from '../../../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  reusedWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import { resolveDispatchAssigneeParty } from '../../../../../orchestration/addressing/orchestration-party'
import type { WorkerStartInput } from './worker-start-input'
import type { startLocalWorker } from './local-worker-start'
import { resolveDispatchCreator } from '../../runs/dispatch-creator'
import { refuseClaimedWorkerTerminal } from '../../../../../orchestration/db/worker-dispatch/worker-terminal-claim'
import { qualifyLiveWorkerFollowUp } from './admission/worker-start-authority'
import { prepareRetainedWorkerChat } from '../follow-up/worker-follow-up-placement'
import { assertWorkerFollowUpUnclaimed } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerEffect } from './placement/worker-placement-topology'
import type { WorkerWorktreeCreationTarget } from './placement/worker-worktree-creation'

function createLocalWorkerStartDispatch(
  {
    runtime,
    db,
    bindRun,
    taskDeps,
    coordinator,
    callerSession,
    existingTask,
    orchestrationMutation,
    helperCreator,
    followUp,
    chatLineage
  }: Parameters<typeof startLocalWorker>[0],
  {
    params,
    requestedWorktree,
    createsWorktree,
    mode,
    resolvedWorktreeId,
    creationTarget,
    agent,
    launchReceipt
  }: {
    params: WorkerStartInput
    requestedWorktree: string
    createsWorktree: boolean
    mode: WorkerStartModeReceipt
    resolvedWorktreeId: string | undefined
    creationTarget: WorkerWorktreeCreationTarget | undefined
    agent: TuiAgent | undefined
    launchReceipt: OrchestrationWorkerLaunchReceipt
  }
) {
  const retainedRun = followUp?.retainedChat ? bindRun() : undefined
  if (retainedRun && followUp) {
    qualifyLiveWorkerFollowUp(
      runtime,
      coordinator,
      params.from,
      callerSession,
      retainedRun.id,
      followUp
    )
    assertWorkerFollowUpUnclaimed(db, followUp.of)
  }
  // No await from the native tab and claim checks through the Dispatch insert.
  const retained = followUp?.retainedChat
    ? prepareRetainedWorkerChat(
        runtime,
        db,
        followUp.retainedChat,
        resolvedWorktreeId,
        Boolean(params.terminal)
      )
    : undefined
  refuseClaimedWorkerTerminal(
    db,
    retained?.authority.handle ?? params.terminal,
    runtime,
    followUp?.of,
    retained?.authority.paneKey
  )
  const run = retainedRun ?? bindRun()
  const effects: WorkerEffect[] = resolvedWorktreeId
    ? [
        { kind: 'worktree', action: 'reused', id: resolvedWorktreeId },
        { kind: 'setup', action: 'not_applicable', state: 'not_applicable' }
      ]
    : []
  const startOptions = {
    worktree: requestedWorktree,
    mode,
    resolvedWorktreeId: resolvedWorktreeId ?? null,
    parentWorkspaceId: creationTarget?.parentWorktreeId ?? creationTarget?.parentFolderWorkspace,
    parentHostId: creationTarget?.parentHostId,
    name: params.name ?? null,
    repo: creationTarget?.repoSelector ?? params.repo ?? null,
    baseBranch: params.baseBranch ?? null,
    terminal: params.terminal ?? null,
    agent: agent ?? null,
    // Mail from a reuse start that never binds still names the agent already running there.
    launch: params.terminal
      ? reusedWorkerLaunchReceipt(
          runtime,
          launchReceipt,
          resolveDispatchAssigneeParty(params.terminal, db)
        )
      : launchReceipt,
    timeoutMs: params.timeoutMs ?? 60_000,
    setup: createsWorktree ? (params.setup ?? 'run') : 'not_applicable',
    setupSource: createsWorktree
      ? params.setup
        ? 'explicit_request'
        : 'orchestration_default'
      : 'existing_worktree'
  }
  const started = db.createStartingWorkerDispatch({
    creator: resolveDispatchCreator(runtime, params.from, callerSession),
    maxDepth: runtime.getNestedWorkerMaxDepth(),
    requiredCreatorDispatchId: helperCreator?.id,
    taskId: existingTask?.id,
    taskSpec: params.spec,
    adoptTaskId: params.adoptTaskId,
    taskTitle: params.taskTitle,
    taskDeps,
    // A helper's Task sits under its creator's Task, so the Run's Task tree shows who started it.
    taskParentId: params.parent ?? helperCreator?.task_id,
    taskRunId: run.id,
    // A handle-less session creates root Tasks: Task lineage is recorded by terminal only.
    taskCreatedByTerminalHandle: coordinator?.terminalHandle ?? undefined,
    taskCreatedByPaneKey: coordinator?.paneKey ?? undefined,
    taskCreatedByProcessIncarnation: coordinator?.terminalHandle
      ? (runtime.getTerminalProcessIncarnation(coordinator.terminalHandle) ?? undefined)
      : undefined,
    taskCreatedByRunGeneration: run.consumer_generation,
    retryOf: params.retryOf,
    startOptions,
    runtimeEpoch: runtime.getRuntimeId(),
    mutationReceipt: orchestrationMutation,
    followUpOf: followUp?.of,
    retainedChat: retained
      ? {
          authority: retained.authority,
          worktreeId: retained.worktreeId,
          effects: [
            ...effects,
            { kind: 'terminal', role: 'agent', action: 'reused', id: retained.authority.handle }
          ]
        }
      : undefined,
    acceptedBy: followUp?.acceptedBy,
    takesMailOf: followUp?.takesMailOf,
    ...(params.origin ? { originRef: params.origin } : {}),
    ...(params.forQuestion ? { forMessageId: params.forQuestion } : {}),
    ...(chatLineage ? { chatLineage } : {})
  })
  return { run, started, retained, effects }
}

export async function admitLocalWorkspaceWorker(
  args: Parameters<typeof createLocalWorkerStartDispatch>[0],
  start: Parameters<typeof createLocalWorkerStartDispatch>[1],
  workspace: Awaited<ReturnType<OrcaRuntimeService['showManagedTerminalWorkspace']>> | undefined
) {
  const { runtime } = args
  if (args.callerSession?.kind === 'peer') {
    return createLocalWorkerStartDispatch(args, start)
  }
  const target = start.creationTarget
  const recordedParent = target?.parentWorktreeId ?? target?.parentFolderWorkspace
  const workspaceParent = workspace ? parentOf(runtime, workspace) : null
  const parent =
    recordedParent ??
    (workspaceParent && normalizeWorkspaceSessionKeyToWorkspaceId(workspaceParent))
  const keys = [parent, workspace?.id].filter((id): id is string => Boolean(id))
  return withWorkspaceWorkerLifecycle(runtime, keys, async () => {
    if (keys.length === 0) {
      assertWorkspaceWorkerAdmission(runtime)
    }
    for (const key of keys) {
      assertWorkspaceWorkerAdmission(runtime, key)
    }
    if (workspace) {
      const current = await runtime.showManagedTerminalWorkspace(
        `id:${workspace.id}`,
        workspace.hostId ?? undefined
      )
      if (
        current.instanceId !== workspace.instanceId ||
        parentOf(runtime, current) !== workspaceParent
      ) {
        throw new Error('The worker workspace changed before admission. Retry the worker start.')
      }
    } else if (recordedParent) {
      const current = await runtime.showManagedWorktree(
        `id:${recordedParent}`,
        target?.parentHostId ?? undefined,
        { matchFolders: true }
      )
      if (
        target?.parentInstanceId !== undefined &&
        current.instanceId !== target.parentInstanceId
      ) {
        throw new Error('The parent workspace changed before admission. Retry the worker start.')
      }
    }
    return createLocalWorkerStartDispatch(args, start)
  })
}

function parentOf(
  runtime: OrcaRuntimeService,
  row: Awaited<ReturnType<OrcaRuntimeService['showManagedTerminalWorkspace']>>
) {
  return runtime.readWorkerAdmissionParent(row.id, row.instanceId) ?? row.parentWorktreeId
}

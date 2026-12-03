import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import { openPipelineRunTab } from '@/components/pipelines/pipeline-run-tab'
import { isPipelineWorkspace } from '@/components/pipelines/use-pipeline-workspace'
import { workflowLaunchReason } from '@/components/pipelines/workflow-publication-diagnostics'
import type { CreateWorktreeResult } from '../../../../../shared/worktree/create-types'
import { activateAndRevealWorktree } from '../activation/worktree-activation'
import { isCreatedWorkspaceInView, showWorktreeCreationError } from './worktree-creation-surface'

export function finishWorkspaceWorkflowCreation(
  creationId: string,
  originView: UISlice['activeView'],
  { worktree, workflowLaunch }: CreateWorktreeResult
): void {
  const state = useAppStore.getState()
  if (
    workflowLaunch?.state !== 'started' ||
    !isPipelineWorkspace(worktree, 3) ||
    workflowLaunch.runId !== worktree.pipeline.runId
  ) {
    const failure = workflowLaunch?.state === 'started' ? undefined : workflowLaunch
    state.updatePendingWorktreeCreation(creationId, {
      worktreeId: worktree.id,
      workflowLaunchFailure: failure?.state ?? 'start_unconfirmed'
    })
    showWorktreeCreationError(state, creationId, originView, workflowCreateReason(failure?.reason))
    return
  }
  const selected = isCreatedWorkspaceInView(state, creationId, worktree.id, originView)
  state.removePendingWorktreeCreation(creationId)
  const open = () => {
    activateAndRevealWorktree(worktree.id, {
      executionHostId: 'local',
      providesInitialSurface: true
    })
    openPipelineRunTab(worktree)
  }
  if (selected) {
    open()
  } else {
    toast.success(
      translate('workspaceComposer.workflow.started', 'Worktree created and pipeline started.'),
      {
        action: { label: translate('pipelines.runDetails', 'Pipeline progress'), onClick: open }
      }
    )
  }
}

export function workflowCreateReason(reason: string | undefined): string {
  switch (reason) {
    case undefined:
      return translate(
        'workspaceComposer.workflow.startReceiptMissing',
        'The pipeline start is unconfirmed. Retry to recover the Run.'
      )
    case 'pipeline_create_setup_approval_changed':
      return translate(
        'workspaceComposer.workflow.setupApprovalChanged',
        'Setup changed on the new worktree. Review and complete setup before launching the pipeline.'
      )
    case 'pipeline_create_setup_spawn_failed':
      return translate(
        'workspaceComposer.workflow.setupSpawnFailed',
        'Workspace setup could not start. Open the worktree to fix setup.'
      )
    case 'pipeline_create_setup_unconfirmed':
      return translate(
        'workspaceComposer.workflow.setupUnconfirmed',
        'Orca could not confirm that setup completed. Open the worktree to inspect setup.'
      )
    default: {
      const exit = /^pipeline_create_setup_exit (-?\d+)$/.exec(reason)
      return exit
        ? translate(
            'workspaceComposer.workflow.setupExit',
            'Setup exited with code {{code}}. Open the worktree to fix setup.',
            { code: exit[1] }
          )
        : workflowLaunchReason(reason, translate)
    }
  }
}

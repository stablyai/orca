import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { workflowCreateReason } from '@/lib/workspace/creation/worktree-creation-workflow-result'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { callPipelineRpc } from './pipeline-api'
import { openPipelineRunTab } from './pipeline-run-tab'
import { isPipelineWorkspace } from './use-pipeline-workspace'

export function WorkspaceWorkflowRecovery({ workspace }: { workspace: Worktree }) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<{ message: string; setup: boolean }>()
  async function recover(setupConfirmed = false) {
    setBusy(true)
    try {
      const { runtimeId } = await callPipelineRpc('status.get', { probe: true })
      const { worktree, workflowLaunch } = await callPipelineRpc<CreateWorktreeResult>(
        'pipeline.v3.workspace.recover',
        {
          projectId: workspace.repoId,
          expectedRuntimeId: runtimeId,
          workspaceId: workspace.id,
          workspaceInstanceId: workspace.instanceId,
          creationId: workspace.workflowCreationId,
          ...(setupConfirmed && { setupConfirmed: true })
        }
      )
      if (workflowLaunch?.state === 'started' && isPipelineWorkspace(worktree, 3)) {
        const state = useAppStore.getState()
        if (
          workspace.workflowCreationId &&
          state.pendingWorktreeCreations[workspace.workflowCreationId]
        ) {
          state.removePendingWorktreeCreation(workspace.workflowCreationId)
        }
        await state.fetchWorktrees(workspace.repoId, { executionHostId: 'local', forceFresh: true })
        if (useAppStore.getState().activeWorktreeId === worktree.id) {
          openPipelineRunTab(worktree)
        }
      } else {
        setIssue({
          message: workflowCreateReason(
            workflowLaunch && 'reason' in workflowLaunch ? workflowLaunch.reason : undefined
          ),
          setup:
            workflowLaunch?.state === 'setup_failed' || workflowLaunch?.state === 'setup_unknown'
        })
      }
    } catch (error) {
      setIssue({
        message: workflowCreateReason(error instanceof Error ? error.message : String(error)),
        setup: false
      })
    }
    setBusy(false)
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1">
      {issue && (
        <p role="alert" className="text-xs text-muted-foreground">
          {issue.message}
        </p>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => void recover(issue?.setup)}
      >
        {issue?.setup
          ? t(
              'workspaceComposer.workflow.confirmSetupAndStart',
              'Setup is complete. Start pipeline'
            )
          : t('workspaceComposer.workflow.recoverStart', 'Recover pipeline start')}
      </Button>
    </div>
  )
}

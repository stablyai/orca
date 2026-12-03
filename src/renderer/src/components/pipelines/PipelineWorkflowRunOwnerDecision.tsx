import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkflowPlan } from '../../../../shared/pipelines/v3/workflow-contract'
import { workflowCommandStage } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { performPipelineRunAction, preparePipelineRunAction } from './pipeline-run-actions'
import { PipelineArtifactView } from './PipelineArtifactView'
import type { PipelineRunRead, PipelineRunScope } from './pipeline-run-read'
import { useWorkflowRequest } from './use-workflow-authoring'

export function PipelineWorkflowRunOwnerDecision({
  read,
  scope,
  onSettled,
  allowRework = true,
  plan
}: {
  read: Pick<PipelineRunRead, 'status' | 'runtimeId'>
  scope: PipelineRunScope
  onSettled: () => void
  allowRework?: boolean
  plan: WorkflowPlan
}) {
  const t = useTranslate()
  const request = useWorkflowRequest()
  const { run, sourceAvailable, sourceRevision } = read.status
  const pin = run.pendingDecision
  if (!pin) {
    return null
  }
  const current = sourceAvailable && pin.sourceRevision === sourceRevision
  const allowed = current && (!run.currentInvocation || run.currentInvocation.state === 'settled')
  const target = plan.stages
    .find(({ id }) => id === run.stageId)
    ?.edges.find(({ on, when }) => on === 'accepted' && !when)?.to
  const continueToCommand =
    target &&
    'stageId' in target &&
    plan.stages.some((stage) => stage.id === target.stageId && workflowCommandStage(stage))

  function decide(action: 'accept' | 'rework') {
    void request.perform(action, async () => {
      await performPipelineRunAction(
        preparePipelineRunAction(
          scope,
          read,
          { kind: 'decide', action },
          request.requestId(`decision:${run.revision}:${action}`)
        )
      )
      onSettled()
    })
  }

  return (
    <SecuritySurface>
      <section
        className="space-y-2 rounded-md border p-3 text-sm"
        aria-label={t('pipelines.ownerDecision', 'Pipeline decision')}
      >
        <h4 className="font-medium">
          {t('pipelines.yourDecisionNeeded', 'Your decision is needed')}
        </h4>
        {run.candidate && (
          <>
            <p className="whitespace-pre-wrap break-words">{run.candidate.summaryPreview}</p>
            <PipelineArtifactView
              scope={scope}
              artifactId={run.candidate.id}
              label={t('pipelines.resultEvidence', 'Result and evidence')}
            />
          </>
        )}
        {current ? (
          <p>
            {continueToCommand
              ? t(
                  'pipelines.command.acceptAgent',
                  'Accept this exact Agent result to continue to Command on the selected workspace.'
                )
              : t('pipelines.workflow.acceptResult', 'Accept the recorded stage result.')}
          </p>
        ) : (
          <p role="status">
            {t(
              'pipelines.command.resultSourceChanged',
              'The source for this result could not be verified. Refresh the run to check the latest result.'
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!allowed || Boolean(request.busy)}
            onClick={() => decide('accept')}
          >
            {t('pipelines.command.acceptContinue', 'Accept and continue')}
          </Button>
          {allowRework && (
            <Button
              variant="secondary"
              size="sm"
              disabled={!allowed || Boolean(request.busy)}
              onClick={() => decide('rework')}
            >
              {t('pipelines.requestRework', 'Request rework')}
            </Button>
          )}
        </div>
        {request.error && (
          <p role="alert" className="break-words text-destructive">
            {request.error}
          </p>
        )}
      </section>
    </SecuritySurface>
  )
}

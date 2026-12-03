import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { callPipelineRpc } from './pipeline-api'
import { PipelineWorkflowRunProgress, type WorkflowRunReceipt } from './PipelineWorkflowRunProgress'
import { readWorkflowRelease, type WorkflowRelease } from './pipeline-workflow-catalog'
import type { WorkflowWorkspace } from './use-pipeline-workspace'

export function WorkspaceWorkflowRun({ workspace }: { workspace: WorkflowWorkspace }) {
  const t = useTranslate()
  const {
    instanceId,
    pipeline: { projectId, runId, digest, version, profileId }
  } = workspace
  const [retry, setRetry] = useState(0)
  const [run, setRun] = useState<{
    receipt: WorkflowRunReceipt
    release: WorkflowRelease
    runtimeId: string
  }>()
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    const key = { schemaVersion: 3 as const, projectId, id: profileId, version: Number(version) }
    void readWorkflowRelease({ key, digest })
      .then(async (release) => {
        const receipt = await callPipelineRpc<WorkflowRunReceipt>('pipeline.v3.run.status', {
          projectId,
          runId,
          expectedRuntimeId: release.runtimeId,
          expectedInstanceId: instanceId
        })
        if (receipt.runId !== runId || receipt.digest !== digest) {
          throw new Error('pipeline_receipt_conflict')
        }
        if (current) {
          setRun({ receipt, release, runtimeId: release.runtimeId })
          setError('')
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      })
    return () => {
      current = false
    }
  }, [digest, instanceId, profileId, projectId, retry, runId, version])

  return (
    <div className="space-y-3 p-4">
      {run ? (
        <PipelineWorkflowRunProgress
          initial={run.receipt}
          plan={run.release.plan}
          projectId={projectId}
          instanceId={instanceId}
          runtimeId={run.runtimeId}
        />
      ) : error ? (
        <>
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button variant="outline" onClick={() => setRetry(retry + 1)}>
            {t('pipelines.retryRead', 'Retry connection')}
          </Button>
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {t('pipelines.loadingRun', 'Loading the pipeline…')}
        </p>
      )}
    </div>
  )
}

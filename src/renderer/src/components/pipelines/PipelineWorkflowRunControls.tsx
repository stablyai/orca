// @protected-copy
import { useId, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  decodePipelineJson,
  PIPELINE_JSON_CODEC
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertWorkflowInput } from '../../../../shared/pipelines/v3/workflow-bindings'
import { workflowCommandStage } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { callPipelineRpc } from './pipeline-api'
import { CanvasChoice } from './PipelineCanvasFields'
import { PipelineWorkflowRunProgress, type WorkflowRunReceipt } from './PipelineWorkflowRunProgress'
import { useWorkflowRequest } from './use-workflow-authoring'
import type { WorkflowRelease } from './pipeline-workflow-catalog'
import { workflowLaunchReason } from './workflow-publication-diagnostics'
import { pipelineEditorCommandStarts } from './pipeline-editor-cache'
import { subscribePipelineRetention } from './pipeline-retention-events'
import { newCommandStart, sendCommandStart } from './pipeline-command-run-start'

type RunTarget = Worktree & { instanceId: string }

function localRunTarget(workspace: Worktree): workspace is RunTarget {
  return Boolean(
    workspace.instanceId &&
    !workspace.isArchived &&
    !workspace.pipeline &&
    !workspace.workflowCreationId &&
    !workspace.runtimeOwnerEnvironmentId &&
    (!workspace.hostId || workspace.hostId === 'local')
  )
}

export function PipelineWorkflowRunControls({
  release,
  projectId,
  runtimeId,
  available
}: {
  release: Pick<WorkflowRelease, 'key' | 'digest' | 'plan'>
  projectId: string
  runtimeId: string
  available: boolean
}) {
  const t = useTranslate()
  const id = useId()
  const request = useWorkflowRequest()
  const rows = useAppStateValue((state) => selectWorktreesByRepo(state)?.[projectId])
  const targets = rows?.filter(localRunTarget) ?? []
  const [instance, setInstance] = useState('')
  const [inputs, setInputs] = useState('{}')
  const [legacyRun, setLegacyRun] = useState<{ receipt: WorkflowRunReceipt; instanceId: string }>()
  const [newRunFor, setNewRunFor] = useState<string>()
  const workspace = targets.find(({ instanceId }) => instanceId === instance)
  const scope = { projectId, expectedRuntimeId: runtimeId }
  const { key, digest, plan } = release
  const command = plan.stages.some(workflowCommandStage)
  const commandStart = useSyncExternalStore(subscribePipelineRetention, () =>
    command ? pipelineEditorCommandStarts.get(digest) : undefined
  )
  const pending = commandStart?.kind === 'pending' ? commandStart : undefined
  const accepted = commandStart?.kind === 'accepted' ? commandStart : undefined
  const started = accepted
    ? { receipt: accepted.receipt, instanceId: accepted.input.workspaceInstanceId }
    : legacyRun
  const preparing = Boolean(accepted && newRunFor === accepted.receipt.runId)
  const retryAvailable = available && pending?.input.expectedRuntimeId === runtimeId

  function start() {
    if (!workspace) {
      return
    }
    void request.perform('start', async () => {
      const selection = {
        ...scope,
        workspaceId: workspace.id,
        workspaceInstanceId: workspace.instanceId,
        key,
        digest
      }
      if (command) {
        await sendCommandStart(newCommandStart(selection, plan, inputs), commandStart)
        return
      }
      assertWorkflowInput(plan, decodePipelineJson(inputs))
      const receipt = await callPipelineRpc<WorkflowRunReceipt>('pipeline.v3.run.start', {
        ...selection,
        requestId: request.requestId(
          `start:${workspace.id}:${workspace.instanceId}:${digest}:${inputs}`
        ),
        inputs: { codec: PIPELINE_JSON_CODEC, jsonText: inputs }
      })
      setLegacyRun({ receipt, instanceId: workspace.instanceId })
    })
  }

  return (
    <section className="space-y-3 rounded-md border p-3" aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className="text-sm font-semibold">
        {t('pipelines.canvas.execution', 'Execution')}
      </h3>
      {started && (
        <PipelineWorkflowRunProgress
          key={started.receipt.runId}
          initial={started.receipt}
          plan={plan}
          projectId={projectId}
          instanceId={started.instanceId}
          runtimeId={runtimeId}
          onNewRun={
            accepted && available && !preparing && !request.busy
              ? () => {
                  setInstance(accepted.input.workspaceInstanceId)
                  setInputs(accepted.input.inputs.jsonText)
                  setNewRunFor(accepted.receipt.runId)
                }
              : undefined
          }
        />
      )}
      {pending && (
        <div className="space-y-2">
          <p role="status" className="text-sm text-muted-foreground">
            {pending.sending
              ? t('pipelines.command.starting', 'Waiting for the Command start receipt…')
              : t(
                  'pipelines.command.startUnknown',
                  'The start is unconfirmed. Retry the original request to recover its Run.'
                )}
          </p>
          {!pending.sending && !retryAvailable && (
            <p className="text-sm text-muted-foreground">
              {t(
                'pipelines.command.retryUnavailable',
                'The original request is retained. Retry requires the original runtime.'
              )}
            </p>
          )}
          {!pending.sending && pending.error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {workflowLaunchReason(pending.error, t)}
            </p>
          )}
          {!pending.sending && (
            <Button
              disabled={!retryAvailable}
              onClick={() => void sendCommandStart(pending.input, pending)}
            >
              {t('pipelines.command.retryStart', 'Retry start')}
            </Button>
          )}
        </div>
      )}
      {!pending && (!started || preparing) && available && (
        <>
          {targets.length > 0 ? (
            <CanvasChoice
              label={t('pipelines.canvas.runTarget', 'Local Git run workspace')}
              value={instance}
              placeholder={t('pipelines.canvas.pickWorkspace', 'Choose a workspace')}
              options={targets.map(
                ({ instanceId, displayName, path }) =>
                  [instanceId, `${displayName || path} · ${path}`] as const
              )}
              disabled={Boolean(request.busy)}
              onChange={setInstance}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                'pipelines.canvas.runNeedsWorkspace',
                'Create an unbound local Git workspace to start this release.'
              )}
            </p>
          )}
          <div className="space-y-1">
            <Label htmlFor={`${id}-inputs`}>
              {t('pipelines.canvas.runInputs', 'Run inputs (JSON)')}
            </Label>
            <Textarea
              id={`${id}-inputs`}
              variant="code"
              rows={3}
              value={inputs}
              disabled={Boolean(request.busy)}
              onChange={(event) => setInputs(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!workspace || Boolean(request.busy)} onClick={start}>
              {t('pipelines.canvas.startRun', 'Start run')}
            </Button>
            {preparing && (
              <Button
                variant="ghost"
                disabled={Boolean(request.busy)}
                onClick={() => setNewRunFor(undefined)}
              >
                {t('pipelines.cancel', 'Cancel')}
              </Button>
            )}
          </div>
        </>
      )}
      {!available && !started && !pending && (
        <p className="text-sm text-muted-foreground">
          {t('pipelines.canvas.unavailableRun', 'This release cannot start on the current host.')}
        </p>
      )}
      {request.error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {workflowLaunchReason(request.error, t)}
        </p>
      )}
    </section>
  )
}

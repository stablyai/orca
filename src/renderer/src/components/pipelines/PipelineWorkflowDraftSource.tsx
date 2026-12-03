import { useId, useState, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import {
  decodePipelineJson,
  decodePipelineJsonUtf8,
  pipelineJsonObject,
  PIPELINE_JSON_MAX_BYTES
} from '../../../../shared/pipelines/v3/canonical-json'
import { workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowAuthoringResult } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import { AUTOMATIC_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-native-profile'
import { newCanvasDraft } from './workflow-canvas-document'
import { PipelineWorkflowAiSource, type WorkflowGeneratorChoice } from './PipelineWorkflowAiSource'
import type { useWorkflowRequest } from './use-workflow-authoring'

export type WorkflowDraftSourceKind = 'ai' | 'manual'

export function PipelineWorkflowDraftSource({
  projectId,
  runtimeId,
  source,
  request,
  open,
  onToggle,
  choice,
  onChoice,
  onOpen,
  onGenerated
}: {
  projectId: string
  runtimeId: string
  source: WorkflowDraftSourceKind
  request: ReturnType<typeof useWorkflowRequest>
  open: boolean
  onToggle: (open: boolean) => void
  choice: WorkflowGeneratorChoice
  onChoice: Dispatch<SetStateAction<WorkflowGeneratorChoice>>
  onOpen: (text: string) => void
  onGenerated: (result: WorkflowAuthoringResult, draftId: string, releaseId: string) => void
}) {
  const t = useTranslate()
  const id = useId()
  const [draftId, setDraftId] = useState('')
  const [releaseId, setReleaseId] = useState('')
  const { busy, perform } = request
  const draftKey = draftId.trim()
  const releaseKey = releaseId.trim() || draftKey
  const hasDraftId = workflowId.safeParse(draftKey).success
  const invalidDraft = Boolean(draftKey) && !hasDraftId
  const invalidRelease = Boolean(releaseId.trim()) && !workflowId.safeParse(releaseKey).success
  const canCreate = hasDraftId && !invalidRelease
  const idHelp = t(
    'pipelines.canvas.idHelp',
    'Use letters, numbers, dots, colons, hyphens or underscores.'
  )
  return (
    <details
      open={open}
      className="rounded-md border bg-card p-4 text-card-foreground"
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium">
        {source === 'ai'
          ? t('pipelines.ai.create', 'Create with AI')
          : t('pipelines.createTemplate', 'Create template')}
      </summary>
      <div className="space-y-4 pt-3">
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor={`${id}-draft`}>
              {t('pipelines.canvas.pipelineName', 'Pipeline name')}
            </Label>
            <Input
              id={`${id}-draft`}
              value={draftId}
              maxLength={128}
              disabled={Boolean(busy)}
              aria-invalid={invalidDraft}
              aria-describedby={invalidDraft ? `${id}-draft-error` : undefined}
              onChange={(event) => setDraftId(event.target.value)}
            />
            {invalidDraft && (
              <p id={`${id}-draft-error`} className="text-xs text-destructive">
                {idHelp}
              </p>
            )}
          </div>
          <details className="space-y-1">
            <summary className="cursor-pointer text-sm font-medium">
              {t('pipelines.technicalDetails', 'Technical details')}
            </summary>
            <Label htmlFor={`${id}-release`}>
              {t('pipelines.workflow.releaseId', 'Release ID')}
            </Label>
            <Input
              id={`${id}-release`}
              value={releaseId}
              placeholder={draftKey}
              maxLength={128}
              disabled={Boolean(busy)}
              aria-invalid={invalidRelease}
              aria-describedby={invalidRelease ? `${id}-release-error` : undefined}
              onChange={(event) => setReleaseId(event.target.value)}
            />
            {invalidRelease && (
              <p id={`${id}-release-error`} className="text-xs text-destructive">
                {idHelp}
              </p>
            )}
          </details>
        </div>
        {source === 'ai' ? (
          <PipelineWorkflowAiSource
            projectId={projectId}
            runtimeId={runtimeId}
            draftId={draftKey}
            releaseId={releaseKey}
            canCreate={canCreate}
            request={request}
            choice={choice}
            onChoice={onChoice}
            onResult={(result) => {
              if (result.status !== 'refinement') {
                onGenerated(result, draftKey, releaseKey)
              }
            }}
          />
        ) : (
          <Button
            disabled={Boolean(busy) || !canCreate}
            onClick={() =>
              onOpen(newCanvasDraft(projectId, draftKey, releaseKey, AUTOMATIC_WORKFLOW_PROFILE))
            }
          >
            {t('pipelines.canvas.newDraft', 'Create draft')}
          </Button>
        )}
        <details className="space-y-3 border-t pt-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t('pipelines.ai.importJson', 'Import JSON')}
          </summary>
          <div className="space-y-1">
            <Label htmlFor={`${id}-import`}>
              {t('pipelines.workflow.import', 'Import a project JSON file')}
            </Label>
            <Input
              id={`${id}-import`}
              type="file"
              accept=".json,application/json"
              disabled={Boolean(busy)}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (!file) {
                  return
                }
                void perform('import', async () => {
                  if (file.size > PIPELINE_JSON_MAX_BYTES) {
                    throw new Error('invalid_json_size')
                  }
                  const text = decodePipelineJsonUtf8(new Uint8Array(await file.arrayBuffer()))
                  const document = decodePipelineJson(text)
                  if (!pipelineJsonObject(document) || document.projectId !== projectId) {
                    throw new Error('pipeline_template_project_mismatch')
                  }
                  onOpen(text)
                })
              }}
            />
          </div>
        </details>
      </div>
    </details>
  )
}

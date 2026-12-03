import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { PIPELINE_JSON_CODEC } from '../../../../shared/pipelines/v3/canonical-json'
import type {
  WorkflowRefinementInput,
  WorkflowRefinementResult
} from '../../../../shared/pipelines/v3/workflow-refinement-contract'
import { PipelineWorkflowAiSource, type WorkflowGeneratorChoice } from './PipelineWorkflowAiSource'
import { useWorkflowRequest } from './use-workflow-authoring'
import { jsonString, type CanvasDocument } from './workflow-canvas-document'
import { refineCommandDraft } from './workflow-command-refinement'

export function PipelineWorkflowRefinement({
  canvas,
  text,
  runtimeId,
  target,
  choice,
  onChoice,
  onChange,
  onClose,
  disabled
}: {
  canvas: CanvasDocument
  text: string
  runtimeId: string
  target: WorkflowRefinementInput['target']
  choice: WorkflowGeneratorChoice
  onChoice: Dispatch<SetStateAction<WorkflowGeneratorChoice>>
  onChange: (text: string) => void
  onClose: () => void
  disabled: boolean
}) {
  const t = useTranslate()
  const panel = useRef<HTMLElement>(null)
  const request = useWorkflowRequest()
  const [preview, setPreview] = useState<{
    reply: WorkflowRefinementResult
    text: string
    instruction: string
  }>()
  const [error, setError] = useState('')
  const change = preview?.reply.change
  const stale = preview && preview.text !== text
  const questions = preview?.reply.questions ?? []
  const context = preview && [...questions, preview.instruction].join('\n').slice(0, 8000)
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [])

  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="space-y-3 rounded-md border p-3"
      aria-label={t('pipelines.ai.refine', 'Refine with AI')}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="break-all text-sm font-semibold">
          {t('pipelines.ai.refineTarget', 'Refine {{target}}', { target: target.id })}
        </h3>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('pipelines.cancel', 'Cancel')}
        </Button>
      </div>
      {preview && !request.busy && !request.failure && (
        <div className="space-y-2" aria-live="polite">
          <p className="break-words text-sm">{preview.reply.summary}</p>
          {questions.length > 0 && (
            <ul className="list-disc space-y-1 break-words pl-4 text-sm">
              {questions.map((question, index) => (
                <li key={`${index}:${question}`}>{question}</li>
              ))}
            </ul>
          )}
          {change && (
            <div className="space-y-2">
              <h4 className="text-sm font-medium">
                {t('pipelines.ai.proposedChanges', 'Proposed changes')}
              </h4>
              <pre className="scrollbar-sleek max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-md border p-2 text-xs">
                {JSON.stringify(change.fields, null, 2)}
              </pre>
              <Button
                size="sm"
                disabled={Boolean(stale || disabled)}
                onClick={() => {
                  if (stale) {
                    return
                  }
                  const edited = refineCommandDraft(canvas, target.id, change)
                  if (edited) {
                    onChange(edited)
                    onClose()
                  } else {
                    setError(
                      t(
                        'pipelines.ai.refinementTargetChanged',
                        'The selected Command changed. Request changes again.'
                      )
                    )
                  }
                }}
              >
                {t('pipelines.ai.applyChanges', 'Apply changes')}
              </Button>
            </div>
          )}
          {stale && (
            <p role="status" className="text-sm text-muted-foreground">
              {t(
                'pipelines.ai.refinementStale',
                'The draft changed while generating. Request changes again to review the latest draft.'
              )}
            </p>
          )}
        </div>
      )}
      <PipelineWorkflowAiSource
        projectId={jsonString(canvas.document.projectId)}
        runtimeId={runtimeId}
        draftId={jsonString(canvas.document.draftId)}
        releaseId={jsonString(canvas.document.releaseId)}
        canCreate={!disabled}
        request={request}
        choice={choice}
        onChoice={onChoice}
        refinement={{
          target,
          context,
          document: { codec: PIPELINE_JSON_CODEC, jsonText: text }
        }}
        onResult={(result, instruction) => {
          if (result.status === 'refinement') {
            setError('')
            setPreview({ reply: result, text, instruction })
          }
        }}
      />
      {(request.error || error) && (
        <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">
          {request.error || error}
        </p>
      )}
    </section>
  )
}

import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  decodePipelineJson,
  encodePipelineJson,
  pipelineJsonObject,
  PIPELINE_JSON_CODEC
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertWorkflowInput } from '../../../../shared/pipelines/v3/workflow-bindings'
import { assertObjectSchema, resolveDataSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { WorkflowWorkspaceStart } from '../../../../shared/pipelines/pipeline-contracts'
import type { WorkflowRelease } from '../pipelines/pipeline-workflow-catalog'
import { NewWorkspaceComposerNoteField } from './NewWorkspaceComposerNoteField'

function readAdditionalInputs(text: string) {
  const value = decodePipelineJson(text)
  if (!pipelineJsonObject(value)) {
    throw new Error('pipeline_input_object_required')
  }
  return value
}

export function useComposerWorkflowInputs({
  release,
  runtimeId,
  inputText,
  onInputChange,
  taskText,
  onTaskChange,
  fromTasks,
  disabled
}: {
  release?: WorkflowRelease
  runtimeId: string
  inputText: string
  onInputChange: (value: string) => void
  taskText: string
  onTaskChange: (value: string) => void
  fromTasks: boolean
  disabled: boolean
}) {
  const t = useTranslate()
  const id = useId()
  const schema = release && assertObjectSchema(release.plan.inputSchema, release.plan.$defs)
  const taskSchema =
    release && schema && Object.hasOwn(schema.properties, 'task')
      ? resolveDataSchema(schema.properties.task, release.plan.$defs)
      : undefined
  const mapsTask =
    taskSchema?.type === 'string' && !taskSchema.enum && taskSchema.const === undefined
  const entry = release?.plan.stages.find((stage) => stage.id === release.plan.entryStageId)
  const entryAgentSkipsTask =
    mapsTask &&
    entry?.kind === 'model' &&
    !Object.values(entry.inputs).some(
      (binding) => binding.from === 'runInput' && binding.key === 'task'
    )
  const extraKeys = Object.keys(schema?.properties ?? {}).filter(
    (key) => !mapsTask || key !== 'task'
  )
  let workflow: WorkflowWorkspaceStart | undefined
  let inputError: string | undefined
  if (release?.workspaceCreate?.available) {
    try {
      const extra = readAdditionalInputs(extraKeys.length ? inputText : '{}')
      if (mapsTask && Object.hasOwn(extra, 'task')) {
        inputError = t(
          'workspaceComposer.workflow.taskInputDuplicate',
          'Enter task in the Task field above.'
        )
      } else if (mapsTask && schema?.required.has('task') && !taskText.trim()) {
        inputError = t(
          'workspaceComposer.workflow.taskInputRequired',
          'Enter a task for this release.'
        )
      } else {
        const values = mapsTask && taskText.trim() ? { ...extra, task: taskText } : extra
        workflow = {
          release: { key: release.key, digest: release.digest },
          expectedRuntimeId: runtimeId,
          inputs: {
            codec: PIPELINE_JSON_CODEC,
            jsonText: encodePipelineJson(assertWorkflowInput(release.plan, values))
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      inputError = t(
        'workspaceComposer.workflow.inputInvalid',
        'Check the JSON against the published input schema. {{detail}}',
        {
          detail: message.replace(/^pipeline_input_invalid /, '')
        }
      )
    }
  }
  const fields = release?.workspaceCreate?.available && (
    <>
      {mapsTask && (
        <NewWorkspaceComposerNoteField
          note={taskText}
          onNoteChange={onTaskChange}
          disabled={disabled}
          workflowTask
        />
      )}
      {fromTasks && !mapsTask && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'workspaceComposer.workflow.taskInputUnsupported',
            'This release has no editable text input named task. Choose another release to pass the task text.'
          )}
        </p>
      )}
      {fromTasks && entryAgentSkipsTask && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'workspaceComposer.workflow.entryAgentSkipsTask',
            'The first Agent has no binding for the task input.'
          )}
        </p>
      )}
      {extraKeys.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor={id}>
            {t('workspaceComposer.workflow.additionalInputs', 'Run inputs (JSON)')}
          </Label>
          <p id={`${id}-schema`} className="break-words text-xs text-muted-foreground">
            {extraKeys
              .map((key) => {
                const type = resolveDataSchema(schema!.properties[key], release.plan.$defs).type
                return `${key}${schema!.required.has(key) ? '*' : ''}${type ? ` (${Array.isArray(type) ? type.join(' | ') : type})` : ''}`
              })
              .join(', ')}
          </p>
          <Textarea
            id={id}
            aria-describedby={`${id}-schema`}
            variant="code"
            rows={3}
            value={inputText}
            disabled={disabled}
            onChange={(event) => onInputChange(event.target.value)}
          />
        </div>
      )}
      {inputError && (
        <p role="status" className="text-xs text-destructive">
          {inputError}
        </p>
      )}
    </>
  )
  return { workflow, fields }
}

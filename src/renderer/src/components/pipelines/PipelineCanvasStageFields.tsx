import { useTranslate } from '@/i18n/use-translate'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import type {
  WorkflowManifestPin,
  WorkflowStage
} from '../../../../shared/pipelines/v3/workflow-contract'
import { jsonObject, jsonString } from './workflow-canvas-document'
import {
  CanvasChoice,
  CanvasDisclosure,
  CanvasTextField,
  canvasNumber
} from './PipelineCanvasFields'

type ModelExecutor = Extract<WorkflowStage, { kind: 'model' }>['executor']

export function CanvasModelFields({
  stage,
  freshOnly,
  allowIndependent = !freshOnly,
  onChange
}: {
  stage: PipelineJsonObject
  freshOnly?: boolean
  allowIndependent?: boolean
  onChange: (update: PipelineJsonObject) => void
}) {
  const t = useTranslate()
  const executor = jsonObject(stage.executor)
  const model = jsonObject(executor.model)
  const session = jsonObject(executor.session)
  const updateExecutor = (update: PipelineJsonObject) =>
    onChange({ executor: { ...executor, ...update } })
  return (
    <>
      <CanvasTextField
        label={t('pipelines.instructions', 'Instructions')}
        value={jsonString(stage.prompt)}
        multiline
        required
        help={t(
          'pipelines.canvas.agentInstructionsHelp',
          'Required. Describe the task and what the agent should return.'
        )}
        onChange={(prompt) => onChange({ prompt })}
      />
      <div className="space-y-2 border-t pt-3">
        <h4 className="text-sm font-medium">{t('pipelines.canvas.environment', 'Environment')}</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <CanvasTextField
            label={t('pipelines.canvas.agent', 'Agent')}
            value={jsonString(executor.agent)}
            code
            required
            help={t(
              'pipelines.canvas.agentHelp',
              'Defaults to Codex. Use an agent available on this host.'
            )}
            onChange={(agent) => updateExecutor({ agent })}
          />
          <CanvasChoice<ModelExecutor['model']['kind']>
            label={t('pipelines.canvas.model', 'Model selection')}
            value={jsonString(model.kind)}
            help={t(
              'pipelines.canvas.modelHelp',
              'Host default uses the agent’s configured model.'
            )}
            options={[
              ['default', t('pipelines.canvas.defaultModel', 'Host default')],
              ['explicit', t('pipelines.canvas.explicitModel', 'Explicit model')]
            ]}
            onChange={(kind) => {
              const { id, ...other } = model
              updateExecutor({
                model: kind === 'explicit' ? { ...other, kind, id: id ?? '' } : { ...other, kind }
              })
            }}
          />
          {model.kind === 'explicit' && (
            <CanvasTextField
              label={t('pipelines.canvas.modelId', 'Model ID')}
              value={jsonString(model.id)}
              code
              onChange={(id) => updateExecutor({ model: { ...model, id } })}
            />
          )}
        </div>
        <CanvasDisclosure
          label={t('pipelines.canvas.sessionOptions', 'Session and review options')}
        >
          {allowIndependent && (
            <CanvasChoice
              label={t('pipelines.canvas.reviewContext', 'Review independence')}
              value={String(stage.independent)}
              options={[
                ['true', t('pipelines.workflow.reviewIndependent', 'Independent review')],
                [
                  'false',
                  t('pipelines.workflow.reviewShared', 'Shared implementation context permitted')
                ]
              ]}
              onChange={(value) => onChange({ independent: value === 'true' })}
            />
          )}
        </CanvasDisclosure>
        {freshOnly ? (
          <p className="text-xs text-muted-foreground">
            {t('pipelines.canvas.freshWorkspaceChat', 'Fresh chat in the run workspace')}
          </p>
        ) : (
          <>
            <CanvasChoice<ModelExecutor['session']['kind']>
              label={t('pipelines.canvas.sessionPolicy', 'Session policy')}
              value={jsonString(session.kind)}
              options={[
                ['fresh', t('pipelines.workflow.sessionFresh', 'Fresh session')],
                ['reuse', t('pipelines.canvas.reuseSession', 'Reuse session group')]
              ]}
              onChange={(kind) => {
                const { groupId, ...other } = session
                updateExecutor({
                  session:
                    kind === 'reuse'
                      ? { ...other, kind, groupId: groupId ?? '' }
                      : { ...other, kind }
                })
              }}
            />
            {session.kind === 'reuse' && (
              <CanvasTextField
                label={t('pipelines.canvas.groupId', 'Session group ID')}
                value={jsonString(session.groupId)}
                code
                onChange={(groupId) => updateExecutor({ session: { ...session, groupId } })}
              />
            )}
          </>
        )}
      </div>
    </>
  )
}

export function CanvasOperationFields({
  stage,
  pin,
  onChange,
  onPin
}: {
  stage: PipelineJsonObject
  pin: PipelineJsonObject
  onChange: (update: PipelineJsonObject) => void
  onPin: (update: Partial<Record<keyof WorkflowManifestPin, string | number>>) => void
}) {
  const t = useTranslate()
  const target = jsonObject(stage.target)
  return (
    <>
      <CanvasTextField
        label={t('pipelines.canvas.targetNamespace', 'Target namespace')}
        code
        value={jsonString(target.namespace)}
        onChange={(namespace) => onChange({ target: { ...target, namespace } })}
      />
      <CanvasTextField
        label={t('pipelines.canvas.manifestId', 'Operation manifest ID')}
        code
        value={jsonString(pin.id)}
        onChange={(id) => onPin({ id })}
      />
      <CanvasTextField
        label={t('pipelines.canvas.manifestRevision', 'Manifest revision')}
        number
        value={typeof pin.revision === 'number' ? pin.revision : jsonString(pin.revision)}
        onChange={(value) => onPin({ revision: canvasNumber(value) })}
      />
      <CanvasTextField
        label={t('pipelines.canvas.manifestDigest', 'Manifest digest')}
        code
        value={jsonString(pin.digest)}
        onChange={(digest) => onPin({ digest })}
      />
    </>
  )
}

export function CanvasAgentResultFormat({
  stage,
  defaultMode,
  update
}: {
  stage: PipelineJsonObject
  defaultMode: 'completion' | 'json'
  update: (data: PipelineJsonObject) => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2 border-t pt-3">
      <h4 className="text-sm font-medium">{t('pipelines.command.outputSettings', 'Result')}</h4>
      <CanvasChoice
        label={t('pipelines.canvas.agentAnswer', 'Agent answer')}
        value={jsonString(stage.resultMode) || defaultMode}
        help={t(
          'pipelines.canvas.agentAnswerHelp',
          'Use a freeform response for a completion record or JSON for fields used by later stages. Set a JSON output schema under stage limits, schemas and bindings.'
        )}
        options={[
          ['completion', t('pipelines.canvas.freeformAnswer', 'Freeform response')],
          ['json', t('pipelines.canvas.structuredAnswer', 'Structured JSON')]
        ]}
        onChange={(resultMode) => update({ resultMode })}
      />
    </div>
  )
}

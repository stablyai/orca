import { useEffect, useId, useState, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { NativeChatModelCombobox } from '@/components/native-chat/session/options/controls/NativeChatModelCombobox'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '@/store'
import { subscribeModelMenuInvalidation } from '@/runtime/native-chat/model-catalogs/model-menu-invalidation'
import { orderEffortLevels } from '../../../../shared/agent-session/options/view/effort-level-order'
import type {
  WorkflowAuthorConnection,
  WorkflowAuthoringResult
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import type {
  WorkflowRefinementInput,
  WorkflowRefinementResult
} from '../../../../shared/pipelines/v3/workflow-refinement-contract'
import { CanvasChoice, CanvasTextField } from './PipelineCanvasFields'
import { callPipelineRpc } from './pipeline-api'
import type { useWorkflowRequest } from './use-workflow-authoring'

import { authorError, readAuthorModels } from './pipeline-workflow-author-model-menu'

export type WorkflowGeneratorChoice = { agent: string; model: string; effort: string }

export function PipelineWorkflowAiSource({
  projectId,
  runtimeId,
  draftId,
  releaseId,
  canCreate,
  request,
  choice,
  onChoice,
  refinement,
  onResult
}: {
  projectId: string
  runtimeId: string
  draftId: string
  releaseId: string
  canCreate: boolean
  request: ReturnType<typeof useWorkflowRequest>
  choice: WorkflowGeneratorChoice
  onChoice: Dispatch<SetStateAction<WorkflowGeneratorChoice>>
  refinement?: WorkflowRefinementInput
  onResult: (
    result: WorkflowAuthoringResult | WorkflowRefinementResult,
    instruction: string
  ) => void
}) {
  const t = useTranslate()
  const openSettings = useAppStore((state) => state.openSettingsTarget)
  const [description, setDescription] = useState('')
  const { agent, model, effort } = choice
  const modelId = useId()
  const [refresh, setRefresh] = useState({ revision: 0, relist: false })
  const [pickerOpen, setPickerOpen] = useState(false)
  const scope = JSON.stringify([projectId, runtimeId, agent, refresh.revision])
  const [catalog, setCatalog] = useState<{
    scope: string
    options?: Awaited<ReturnType<typeof readAuthorModels>>
    error?: string
  }>()
  const { busy, perform, clearFailure } = request
  const options = catalog?.scope === scope ? catalog.options : undefined
  const error = catalog?.scope === scope ? catalog.error : undefined
  const selection = options?.models.find(({ id }) => id === model)
  const effortChoices = selection && 'choices' in selection.effort ? selection.effort.choices : []
  const effortReason =
    selection && 'reason' in selection.effort ? selection.effort.reason : undefined
  const provider = getAgentCatalog().find(({ id }) => id === agent)
  const unavailable = options?.unavailable?.reason
  const connectionError =
    error ||
    (unavailable === 'notSignedIn'
      ? t('pipelines.ai.signIn', 'Sign in to the selected connection to list its models.')
      : unavailable === 'cliMissing'
        ? t('pipelines.ai.cliMissing', 'The selected connection’s CLI is unavailable.')
        : unavailable &&
          t('pipelines.ai.cliNotRunnable', 'The selected connection’s command could not run.'))

  useEffect(() => {
    if (!agent) {
      return
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
    void readAuthorModels(projectId, runtimeId, agent, signal, {
      refresh: refresh.relist ? true : undefined
    }).then(
      (result) => {
        if (!controller.signal.aborted) {
          setCatalog({ scope, options: result })
        }
      },
      (cause) => {
        if (!controller.signal.aborted) {
          setCatalog({ scope, error: authorError(cause) })
        }
      }
    )
    return () => controller.abort()
  }, [projectId, runtimeId, agent, refresh, scope])

  const connectionId = options?.connectionId
  useEffect(() => {
    if (!agent) {
      return
    }
    let active = true
    const unsubscribe = subscribeModelMenuInvalidation({ kind: 'local' }, () => {
      void callPipelineRpc<{ author: WorkflowAuthorConnection }>('pipeline.v3.template.discover', {
        projectId,
        expectedRuntimeId: runtimeId,
        authorAgent: agent
      }).then(
        ({ author }) => {
          if (active && (!author.available || connectionId !== author.connectionId)) {
            onChoice((previous) => ({ ...previous, model: '', effort: '' }))
            setPickerOpen(false)
            clearFailure()
            setRefresh(({ revision }) => ({ revision: revision + 1, relist: false }))
          }
        },
        () => {}
      )
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [projectId, runtimeId, agent, connectionId, clearFailure, onChoice])

  useEffect(() => {
    if (!model || effortReason !== 'unconfirmed' || !connectionId) {
      return
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
    void readAuthorModels(projectId, runtimeId, agent, signal, { selectedModel: model }).then(
      (result) => {
        if (
          !controller.signal.aborted &&
          result.connectionId === connectionId &&
          result.models.length
        ) {
          setCatalog({ scope, options: result })
        }
      },
      () => {}
    )
    return () => controller.abort()
  }, [projectId, runtimeId, agent, connectionId, model, effortReason, scope])

  function resetSelection() {
    setCatalog(undefined)
    setPickerOpen(false)
    clearFailure()
  }

  return (
    <fieldset disabled={Boolean(busy)} className="min-w-0 space-y-3">
      <CanvasTextField
        label={
          refinement
            ? t('pipelines.ai.refinementRequest', 'What should change?')
            : t('pipelines.workflow.procedure', 'Describe the procedure')
        }
        value={description}
        multiline
        maxLength={4000}
        onChange={setDescription}
      />
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <CanvasChoice
          label={t('pipelines.ai.connection', 'Orca connection')}
          placeholder={t('pipelines.ai.selectConnection', 'Choose a connection')}
          value={agent}
          disabled={Boolean(busy)}
          options={getAgentCatalog().map(({ id, label }) => [id, label])}
          onChange={(next) => {
            resetSelection()
            onChoice({ agent: next, model: '', effort: '' })
            setRefresh(({ revision }) => ({ revision: revision + 1, relist: false }))
          }}
        />
        <div className="min-w-0 space-y-1">
          <Label htmlFor={modelId} id={`${modelId}-label`}>
            {t('pipelines.ai.model', 'Generator model')}
          </Label>
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                id={modelId}
                size="sm"
                variant="outline"
                className="w-full justify-start"
                aria-labelledby={`${modelId}-label ${modelId}-value`}
                disabled={!options?.models.length || Boolean(busy)}
              >
                <span id={`${modelId}-value`} className="truncate">
                  {selection?.label ?? t('pipelines.ai.selectModel', 'Choose a model')}
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-80" tone="menu" align="start">
              <NativeChatModelCombobox
                choices={(options?.models ?? []).map(
                  ({ id, label, description, resolvedModel }) => ({
                    value: id,
                    label,
                    description: resolvedModel && resolvedModel !== id ? resolvedModel : description
                  })
                )}
                currentValue={model}
                readOnly={false}
                readOnlyReason={null}
                busy={Boolean(busy)}
                onSelect={(id) => {
                  request.clearFailure()
                  onChoice((previous) => ({ ...previous, model: id, effort: '' }))
                  setPickerOpen(false)
                }}
              />
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {provider && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          {options && !unavailable && (
            <span>
              {t(
                'pipelines.ai.activeAccount',
                'Using the active {{provider}} account on this host.',
                {
                  provider: provider.label
                }
              )}
            </span>
          )}
          <Button
            variant="link"
            size="xs"
            onClick={() => openSettings({ pane: 'accounts', repoId: null })}
          >
            {t('pipelines.ai.accounts', 'Manage accounts')}
          </Button>
          <Button
            variant="link"
            size="xs"
            onClick={() => {
              resetSelection()
              onChoice((previous) => ({ ...previous, model: '', effort: '' }))
              setRefresh(({ revision }) => ({ revision: revision + 1, relist: true }))
            }}
          >
            {t('pipelines.reloadModels', 'Reload available models')}
          </Button>
        </div>
      )}
      {connectionError ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {connectionError}
        </p>
      ) : agent && !options?.models.length ? (
        <p role="status" className="text-sm text-muted-foreground">
          {options
            ? t(
                'pipelines.ai.noModels',
                'This connection returned no verified models. Check the account and reload its models.'
              )
            : t('pipelines.ai.loadingModels', 'Reading models from the selected connection…')}
        </p>
      ) : null}
      {selection && (
        <p className="break-all text-xs text-muted-foreground">
          {t('pipelines.ai.exactModel', 'Model ID')}{' '}
          <code>{selection.resolvedModel ?? selection.id}</code>
        </p>
      )}
      {selection && (
        <CanvasChoice
          label={t('pipelines.ai.effort', 'Generator reasoning effort')}
          value={effort ? `effort:${effort}` : 'default'}
          options={[
            ['default', t('pipelines.ai.defaultEffort', 'Connection default')],
            ...orderEffortLevels(effortChoices).map(
              ({ value, label }) => [`effort:${value}`, label] as const
            )
          ]}
          disabled={Boolean(busy) || !effortChoices.length}
          help={
            effortReason === 'transport'
              ? t(
                  'pipelines.ai.transportEffort',
                  'The isolated text API uses only the connection’s default effort.'
                )
              : effortReason === 'variant'
                ? t('pipelines.ai.variantEffort', 'The selected model variant determines effort.')
                : effortReason === 'unconfirmed'
                  ? t(
                      'pipelines.ai.unconfirmedEffort',
                      'This connection has no confirmed effort options for this model.'
                    )
                  : effortReason === 'noEfforts'
                    ? t(
                        'pipelines.ai.noEfforts',
                        'This model offers no selectable effort through this connection.'
                      )
                    : undefined
          }
          onChange={(next) => {
            clearFailure()
            onChoice((previous) => ({
              ...previous,
              effort: next === 'default' ? '' : next.slice('effort:'.length)
            }))
          }}
        />
      )}
      <Button
        variant={refinement ? 'outline' : 'default'}
        disabled={!canCreate || !options || !selection || !description.trim() || Boolean(busy)}
        onClick={() => {
          if (!options || !selection) {
            return
          }
          void perform('generate', async () => {
            try {
              onResult(
                await callPipelineRpc<WorkflowAuthoringResult | WorkflowRefinementResult>(
                  'pipeline.v3.template.generate',
                  {
                    projectId,
                    expectedRuntimeId: runtimeId,
                    draftId,
                    releaseId,
                    description,
                    refinement,
                    author: {
                      agent,
                      connectionId: options.connectionId,
                      model: selection.id,
                      ...(effort && { effort })
                    }
                  }
                ),
                description
              )
            } catch (cause) {
              throw new Error(authorError(cause))
            }
          })
        }}
      >
        {refinement
          ? busy === 'generate'
            ? t('pipelines.ai.refining', 'Generating changes…')
            : t('pipelines.ai.requestChanges', 'Suggest changes')
          : busy === 'generate'
            ? t('pipelines.workflow.generating', 'Generating draft…')
            : t('pipelines.ai.generate', 'Generate draft')}
      </Button>
    </fieldset>
  )
}

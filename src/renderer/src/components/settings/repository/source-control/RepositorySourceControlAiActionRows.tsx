import { SourceControlTextActionAgentPicker } from '../../source-control/text-actions/SourceControlTextActionAgentPicker'
import { hasOwnActionOverride } from './repository-source-control-ai-draft'
import { readActionRecipeTextDraft } from './repository-source-control-ai-recipe-text'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

import { useRepositoryActionPickerInputs } from './use-repository-action-picker-inputs'
import { shallow } from '@/store/shallow'
import { sameAgentLaunchPickerModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { selectSourceControlActionRecipe } from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import type { RepositorySourceControlAiActionRowsProps } from './repository-source-control-ai-action-rows-props'
import { sourceControlActionExecutionArgs } from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import type { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import type { NativeChatDefaultSettings } from '../../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  SourceControlActionAgentPickerView,
  sourceControlActionAgentPreview
} from '../../source-control/SourceControlActionAgentPicker'
import { memo, useMemo, type JSX } from 'react'
import { invalidateAgentPickerDrafts } from '../../../agent/agent-launch-picker-drafts'

import { isCustomAgentId } from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'

import {
  type SourceControlActionId,
  SOURCE_CONTROL_ACTION_IDS,
  resolveSourceControlActionCommandTemplate
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { RepositorySourceControlAiActionSaveControls } from './RepositorySourceControlAiActionSaveControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SourceControlActionVariableChips } from '../../../source-control/SourceControlActionVariableChips'
import {
  getTemplateWorkContextWarningCode,
  SourceControlTemplateWorkContextWarning
} from '../../../source-control/SourceControlTemplateWorkContextWarning'
import {
  getActionDescriptions,
  SOURCE_CONTROL_TEXT_ACTION_ID_SET,
  getSourceControlActionAgentSupportText,
  getSourceControlActionAgentWarningText,
  getSourceControlActionLabel,
  SOURCE_CONTROL_AGENT_ARGS_PLACEHOLDER
} from '../../source-control/source-control-action-recipe-options'
import {
  ACTION_MODE_INHERIT,
  ACTION_MODE_OVERRIDE,
  DEFAULT_AGENT_VALUE,
  actionScopeLabel,
  agentArgsStateLabel,
  commandTemplateStateLabel,
  readInheritedAgentArgs,
  resolveAgentArgsPlaceholderAgent
} from './repository-source-control-ai-labels'
import { getRepositorySourceControlAiActionRecipeSectionId } from '../repository-settings-targets'
import { useTranslate } from '@/i18n/use-translate'
import { SourceControlActionOptionField } from '../../../agent/launch-settings/AgentChoiceOptionField'
import { pickSourceControlLaunchAgent } from '../../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { captureSourceControlActionSelection } from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'

export function RepositorySourceControlAiActionRows(
  props: RepositorySourceControlAiActionRowsProps
): JSX.Element {
  const inputs = useRepositoryActionPickerInputs(props)
  return <SelectedRepositoryActionRows {...props} {...inputs} />
}

const SelectedRepositoryActionRows = memo(
  function SelectedRepositoryActionRows({
    repoId,
    repoAi,
    actionTextDrafts,
    source,
    defaultTuiAgent,
    writeSourceControlAiSettings,
    onActionTextModelChoice,
    onActionModeChange,
    onActionAgentChange,
    onActionLaunchPreferencesChange,
    onActionTemplateChange,
    onActionAgentArgsChange,
    onAppendVariable,
    savingActionIds,
    actionDirtyById,
    onActionDiscard,
    onActionSave,
    draftScopes,
    observation,
    canSaveSurface,
    nativeDetectedAgents,
    disabledAgents
  }: RepositorySourceControlAiActionRowsProps & {
    draftScopes: Map<SourceControlActionId, object>
    observation: ReturnType<typeof useAgentMenuObservation>
    canSaveSurface: boolean
    nativeDetectedAgents: TuiAgent[] | null
    disabledAgents: TuiAgent[] | undefined
    agentDefaultSurface: NativeChatDefaultSettings['agentDefaultSurface']
    nativeChatProviders: NativeChatDefaultSettings['nativeChatProviders']
  }): JSX.Element {
    const t = useTranslate()
    useUiLanguageRevision()
    const selections = useMemo(
      () =>
        new Map(
          SOURCE_CONTROL_ACTION_IDS.map((actionId) => [
            actionId,
            captureSourceControlActionSelection({
              settings: { sourceControlAi: source },
              repo: { sourceControlAi: repoAi },
              actionId
            })
          ])
        ),
      [source, repoAi]
    )
    const recipes = useMemo(
      () =>
        new Map(
          [...selections].map(([id, selection]) => [id, selectSourceControlActionRecipe(selection)])
        ),
      [selections]
    )
    return (
      <div data-settings-row="" className="space-y-3 py-3">
        <Label className="text-xs font-medium">
          {t(
            'auto.components.settings.RepositorySourceControlAiActionRows.f0aa2cfaea',
            'Action recipes'
          )}
        </Label>
        {SOURCE_CONTROL_ACTION_IDS.map((actionId) => {
          const hasOverride = hasOwnActionOverride(repoAi.actionOverrides, actionId)
          const override = repoAi.actionOverrides?.[actionId]
          const inheritedTemplate = resolveSourceControlActionCommandTemplate(
            source.actions,
            actionId
          )
          const inheritedAgentArgs = readInheritedAgentArgs(source, actionId)
          const templateValue =
            hasOverride && typeof override?.commandInputTemplate === 'string'
              ? override.commandInputTemplate
              : ''
          const agentArgsValue =
            hasOverride && typeof override?.agentArgs === 'string' ? override.agentArgs : ''
          const recipe = recipes.get(actionId)!
          const effectiveAgent = recipe.agentId
          const selectedAgent =
            effectiveAgent && !isCustomAgentId(effectiveAgent) ? effectiveAgent : null
          const isLaunchAction = !SOURCE_CONTROL_TEXT_ACTION_ID_SET.has(actionId)
          const actual = isLaunchAction
            ? sourceControlActionAgentPreview(observation, selectedAgent)
            : nativeDetectedAgents === null
              ? { status: 'pending' as const }
              : {
                  status: 'ready' as const,
                  agent: pickSourceControlLaunchAgent({
                    savedAgent: selectedAgent,
                    defaultAgent: defaultTuiAgent,
                    detectedAgents: nativeDetectedAgents,
                    disabledAgents
                  })
                }
          const pickerAgent =
            effectiveAgent || actual.status === 'pending'
              ? resolveAgentArgsPlaceholderAgent(
                  effectiveAgent,
                  source,
                  actionId,
                  isLaunchAction ? observation.preferences.defaultTuiAgent : defaultTuiAgent
                )
              : actual.agent
          const agentArgsPlaceholder =
            hasOverride && agentArgsValue
              ? ''
              : (pickerAgent
                  ? sourceControlActionExecutionArgs(recipe, pickerAgent)
                  : inheritedAgentArgs) ||
                (isLaunchAction ? '' : SOURCE_CONTROL_AGENT_ARGS_PLACEHOLDER)
          const agentWarningText = getSourceControlActionAgentWarningText(
            actionId,
            effectiveAgent,
            t
          )
          const agentSupportText = getSourceControlActionAgentSupportText(actionId, t)
          const actionDirty = actionDirtyById[actionId]
          const isSavingAction = savingActionIds[actionId] === true
          const sectionId = getRepositorySourceControlAiActionRecipeSectionId(repoId, actionId)
          const workContextWarningCode = getTemplateWorkContextWarningCode(
            actionId,
            hasOverride ? templateValue : inheritedTemplate
          )
          const workContextWarningId = `${sectionId}-command-template-work-context-error`
          return (
            <div
              key={actionId}
              id={sectionId}
              data-settings-section={sectionId}
              className="scroll-mt-8 space-y-3 rounded-md border border-border px-3 py-3"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-medium text-foreground">
                    {getSourceControlActionLabel(actionId, t)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {getActionDescriptions()[actionId]}
                  </p>
                  <div className="flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{actionScopeLabel(hasOverride, t)}</span>
                    <span>
                      {commandTemplateStateLabel({ hasOverride, inheritedTemplate, actionId }, t)}
                    </span>
                    <span>{agentArgsStateLabel({ recipe, agent: pickerAgent, override }, t)}</span>
                  </div>
                </div>
                <Select
                  value={hasOverride ? ACTION_MODE_OVERRIDE : ACTION_MODE_INHERIT}
                  onValueChange={(value) => {
                    const scope = draftScopes.get(actionId)
                    if (scope) {
                      invalidateAgentPickerDrafts(scope)
                    }
                    onActionModeChange(actionId, value)
                  }}
                >
                  <SelectTrigger
                    aria-label={getSourceControlActionLabel(actionId, t)}
                    size="sm"
                    className="h-auto! min-h-8 max-w-full text-left whitespace-normal w-full shrink-0 sm:w-fit sm:min-w-[150px] sm:max-w-[45%]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ACTION_MODE_INHERIT}>
                      {t(
                        'auto.components.settings.RepositorySourceControlAiActionRows.403876bb48',
                        'Use global'
                      )}
                    </SelectItem>
                    <SelectItem value={ACTION_MODE_OVERRIDE}>
                      {t(
                        'auto.components.settings.RepositorySourceControlAiActionRows.1cd88d470a',
                        'Customize'
                      )}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid min-w-0 grid-cols-1 items-start gap-3">
                <div className="space-y-2">
                  <Label className="text-[11px] text-muted-foreground">
                    {t(
                      'auto.components.settings.RepositorySourceControlAiActionRows.f4310cf63f',
                      'Agent'
                    )}
                  </Label>
                  {isLaunchAction ? (
                    <SourceControlActionAgentPickerView
                      draftScope={draftScopes.get(actionId)}
                      agent={selectedAgent}
                      surface={recipe.surface}
                      cli={observation.selectionFor(selectedAgent, recipe.surface).cli}
                      observation={observation}
                      canSaveSurface={canSaveSurface}
                      disabled={!hasOverride || isSavingAction}
                      selection={selections.get(actionId)}
                      onSetupPick={(selection, previous, argumentsAuthored) =>
                        onActionLaunchPreferencesChange(
                          actionId,
                          selection.source.authoredPreferences,
                          argumentsAuthored ||
                            selection.current.agentArgs !== previous.current.agentArgs
                            ? selection.current.agentArgs
                            : undefined,
                          selection.current.argumentChoices !== previous.current.argumentChoices
                            ? (selection.current.argumentChoices ?? null)
                            : undefined
                        )
                      }
                      onPick={(agent, choice) =>
                        onActionAgentChange(actionId, agent ?? DEFAULT_AGENT_VALUE, choice)
                      }
                    />
                  ) : (
                    <SourceControlTextActionAgentPicker
                      actionId={actionId}
                      agent={effectiveAgent ?? null}
                      source={source}
                      repoId={repoId}
                      repoAi={repoAi}
                      draft={{
                        ...readActionRecipeTextDraft(repoAi, actionId),
                        modelEdits: actionTextDrafts?.[actionId]?.modelEdits,
                        commandInputTemplate: templateValue,
                        agentArgs: override?.agentArgs ?? recipe.agentArgs ?? ''
                      }}
                      draftScope={draftScopes.get(actionId)}
                      disabled={!hasOverride || isSavingAction}
                      onAgentChange={(value) => onActionAgentChange(actionId, value)}
                      onChange={(choice, agentArgs, edits) =>
                        onActionTextModelChoice?.(actionId, choice, agentArgs, edits)
                      }
                      writeSourceControlAiSettings={writeSourceControlAiSettings}
                    />
                  )}
                  {agentWarningText ? (
                    <p className="text-[11px] text-destructive">{agentWarningText}</p>
                  ) : agentSupportText ? (
                    <p className="text-[11px] text-muted-foreground">{agentSupportText}</p>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-start gap-3">
                  {!isLaunchAction ? (
                    <SourceControlActionOptionField
                      label={t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')}
                      controlId={`${sectionId}-arguments`}
                    >
                      <Input
                        id={`${sectionId}-arguments`}
                        value={agentArgsValue}
                        onChange={(event) => onActionAgentArgsChange(actionId, event.target.value)}
                        disabled={!hasOverride}
                        placeholder={agentArgsPlaceholder}
                        spellCheck={false}
                        className="h-8 font-mono text-xs disabled:cursor-not-allowed disabled:bg-muted/40"
                      />
                    </SourceControlActionOptionField>
                  ) : null}
                </div>
                <div className="space-y-2">
                  <Label variant="settings" htmlFor={`${sectionId}-command-template`}>
                    {t(
                      'auto.components.settings.RepositorySourceControlAiActionRows.548a6e1281',
                      'Command template'
                    )}
                  </Label>
                  <textarea
                    id={`${sectionId}-command-template`}
                    rows={3}
                    value={templateValue}
                    onChange={(event) => onActionTemplateChange(actionId, event.target.value)}
                    disabled={!hasOverride}
                    placeholder={inheritedTemplate}
                    spellCheck={false}
                    aria-invalid={(hasOverride && workContextWarningCode !== null) || undefined}
                    aria-describedby={workContextWarningCode ? workContextWarningId : undefined}
                    className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:bg-muted/40"
                  />
                  <SourceControlTemplateWorkContextWarning
                    id={workContextWarningId}
                    code={workContextWarningCode}
                  />
                  <SourceControlActionVariableChips
                    actionId={actionId}
                    disabled={!hasOverride}
                    onInsert={(variable) => onAppendVariable(actionId, variable)}
                  />
                </div>
              </div>
              {hasOverride ? (
                <RepositorySourceControlAiActionSaveControls
                  actionDirty={actionDirty}
                  isSavingAction={isSavingAction}
                  saveDisabled={workContextWarningCode !== null}
                  onDiscard={() => {
                    const scope = draftScopes.get(actionId)
                    if (scope) {
                      invalidateAgentPickerDrafts(scope)
                    }
                    onActionDiscard(actionId)
                  }}
                  onSave={() => onActionSave(actionId)}
                />
              ) : null}
            </div>
          )
        })}
      </div>
    )
  },
  (a, b) => {
    const { observation: x, ...before } = a
    const { observation: y, ...after } = b
    // The surface default stays in this shallow compare so the closed "(CLI)" label updates.
    return (
      shallow(before, after) &&
      x.preferencesPending === y.preferencesPending &&
      x.preferences.defaultTuiAgent === y.preferences.defaultTuiAgent &&
      x.preferences.disabledTuiAgents === y.preferences.disabledTuiAgents &&
      sameAgentLaunchPickerModel(x.model, y.model)
    )
  }
)

import { useId, useState } from 'react'
import { SourceControlTextActionAgentPicker } from './text-actions/SourceControlTextActionAgentPicker'
import type { SourceControlAiModelEdits } from '../../../../../shared/source-control/ai/settings/source-control-ai-action-model-edits'
import type {
  SourceControlAiSettings,
  SourceControlAiModelChoice,
  SourceControlAiSettingsPatch
} from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import {
  useAgentPickerDraftScope,
  invalidateAgentPickerDrafts
} from '../../agent/agent-launch-picker-drafts'
import { canonicalSourceControlActionSelection } from '../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import type { ActionArgumentChoices } from '../../../../../shared/source-control/ai/recipes/source-control-action-argument-document'
import { SourceControlActionAgentPicker } from './SourceControlActionAgentPicker'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { CustomAgentId } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { isCustomAgentId } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import type {
  SourceControlActionRecipe,
  AiActionId,
  SourceControlActionLaunchPreferences
} from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { SourceControlActionVariableChips } from '../../source-control/SourceControlActionVariableChips'
import {
  getTemplateWorkContextWarningCode,
  SourceControlTemplateWorkContextWarning
} from '../../source-control/SourceControlTemplateWorkContextWarning'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import type { ActionRecipeDraftValue } from './source-control-ai-action-recipe-draft'
import {
  getActionDescriptions,
  AI_TEXT_ACTION_ID_SET,
  getSourceControlActionAgentSupportText,
  getSourceControlActionAgentWarningText,
  getSourceControlActionLabel,
  SOURCE_CONTROL_AGENT_ARGS_PLACEHOLDER
} from './source-control-action-recipe-options'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SourceControlActionOptionField } from '../../agent/launch-settings/AgentChoiceOptionField'

const DEFAULT_AGENT_VALUE = '__default_agent__'

type SourceControlActionRecipeRowProps<ActionId extends AiActionId> = {
  actionId: ActionId
  /** Anchor a settings deep link can scroll to and highlight. */
  sectionId?: string
  source?: SourceControlAiSettings
  /** Paired remote host environment ID when editing that host's text action (#72122). */
  remoteEnvironmentId?: string
  hostDefaultTuiAgent?: TuiAgent | 'blank' | null
  hostDisabledTuiAgents?: TuiAgent[]
  /** Lets the text picker save model lists the CLI reports. */
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
  /** The settings catalog receiving discovered models: a remote host's own or this device's. */
  modelDiscoveryCatalog?: 'this-device' | 'host'
  onTextModelChoiceChange?: (
    actionId: ActionId,
    choice: SourceControlAiModelChoice | undefined,
    agentArgs: string,
    edits: SourceControlAiModelEdits | undefined
  ) => void
  setupDiscardSignal?: number
  selectedAgent: TuiAgent | CustomAgentId | null
  draftValue: ActionRecipeDraftValue
  baseValue: ActionRecipeDraftValue
  isSavingTemplate: boolean
  hasUnsavedChanges?: boolean
  defaultAgentLabel?: string
  defaultAgentRunsPick?: (agent: TuiAgent) => boolean
  defaultAgentSupportText?: string
  defaultAgentArgsPlaceholder?: string
  repoOverrideNote?: React.ReactNode
  onAgentChange: (
    actionId: ActionId,
    value: string,
    choice?: Pick<SourceControlActionRecipe, 'surface'>
  ) => void
  surface?: SourceControlActionRecipe['surface']
  /** Launch actions only, for chats and terminals alike; text actions run headless through CLI arguments. */
  launchPreferences?: SourceControlActionLaunchPreferences
  onLaunchPreferencesChange?: (
    actionId: ActionId,
    value: SourceControlActionLaunchPreferences | undefined,
    userArgs?: string,
    argumentChoices?: ActionArgumentChoices | null
  ) => void
  onTemplateChange: (actionId: ActionId, value: string) => void
  onAgentArgsChange: (actionId: ActionId, value: string, commit?: boolean) => void
  onAppendVariable: (actionId: ActionId, variable: string) => void
  onDiscard: (actionId: ActionId) => void
  onSave: (actionId: ActionId) => void
}

function getActionLabel(actionId: AiActionId, t: Translate = translate): string {
  if (actionId === 'conversationName') {
    return t('settings.chat.names.recipe', 'Chat name')
  }
  if (actionId === 'dictationCleanup') {
    return ''
  }
  return getSourceControlActionLabel(actionId, t)
}

export function SourceControlActionRecipeRow<ActionId extends AiActionId>({
  actionId,
  sectionId,
  source,
  remoteEnvironmentId,
  hostDefaultTuiAgent,
  hostDisabledTuiAgents,
  modelDiscoveryCatalog,
  onTextModelChoiceChange,
  writeSourceControlAiSettings,
  setupDiscardSignal,
  selectedAgent,
  draftValue,
  baseValue,
  isSavingTemplate,
  hasUnsavedChanges,
  defaultAgentLabel,
  defaultAgentRunsPick,
  defaultAgentSupportText,
  defaultAgentArgsPlaceholder,
  repoOverrideNote,
  onAgentChange,
  surface,
  launchPreferences,
  onLaunchPreferencesChange,
  onTemplateChange,
  onAgentArgsChange,
  onAppendVariable,
  onDiscard,
  onSave
}: SourceControlActionRecipeRowProps<ActionId>): React.JSX.Element {
  const t = useTranslate()
  const fieldIdPrefix = useId()
  const draftScope = useAgentPickerDraftScope(setupDiscardSignal)
  const isLaunchAction = !AI_TEXT_ACTION_ID_SET.has(actionId)
  // The picker's Permissions and Arguments need the card's full width, under its header row.
  const [launchFields, setLaunchFields] = useState<HTMLDivElement | null>(null)
  const templateDirty =
    hasUnsavedChanges ?? JSON.stringify(draftValue) !== JSON.stringify(baseValue)
  const agentArgsPlaceholder =
    (!selectedAgent && defaultAgentArgsPlaceholder) || SOURCE_CONTROL_AGENT_ARGS_PLACEHOLDER
  const agentWarningText = getSourceControlActionAgentWarningText(actionId, selectedAgent, t)
  const agentSupportText =
    (!selectedAgent && defaultAgentSupportText) ||
    getSourceControlActionAgentSupportText(actionId, t)
  const workContextWarningCode = getTemplateWorkContextWarningCode(
    actionId,
    draftValue.commandInputTemplate
  )
  const workContextWarningId = `${fieldIdPrefix}-command-template-work-context-error`

  return (
    <div
      id={sectionId}
      data-settings-section={sectionId}
      className="@container/recipe scroll-mt-8 rounded-md border border-border px-3 py-3"
    >
      <div className="flex flex-col gap-3 @min-[480px]/recipe:flex-row @min-[480px]/recipe:items-start @min-[480px]/recipe:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground">{getActionLabel(actionId, t)}</p>
          <p className="text-[11px] text-muted-foreground">{getActionDescriptions()[actionId]}</p>
          {actionId === 'commitMessage' ? (
            // The global Commit message model is also the other text actions' fallback.
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.source.control.action.recipe.options.commitMessageSharedModel',
                'Pull request details, Branch name and Chat name inherit this model when set to “Same as default”.'
              )}
            </p>
          ) : null}
        </div>
        <div className="w-full shrink-0 space-y-1 @min-[480px]/recipe:w-[220px]">
          {isLaunchAction ? (
            <SourceControlActionAgentPicker
              draftScope={draftScope}
              launchDefaultsContainer={launchFields}
              agent={selectedAgent && !isCustomAgentId(selectedAgent) ? selectedAgent : null}
              surface={surface}
              disabled={isSavingTemplate}
              selection={canonicalSourceControlActionSelection({
                ...draftValue,
                agentId: selectedAgent,
                surface,
                launchPreferences
              })}
              onSetupPick={(selection, previous, argumentsAuthored) =>
                onLaunchPreferencesChange?.(
                  actionId,
                  selection.source.authoredPreferences,
                  argumentsAuthored || selection.current.agentArgs !== previous.current.agentArgs
                    ? selection.current.agentArgs
                    : undefined,
                  selection.current.argumentChoices !== previous.current.argumentChoices
                    ? (selection.current.argumentChoices ?? null)
                    : undefined
                )
              }
              onPick={(agent, choice) =>
                onAgentChange(actionId, agent ?? DEFAULT_AGENT_VALUE, choice)
              }
            />
          ) : (
            <SourceControlTextActionAgentPicker
              actionId={actionId}
              agent={selectedAgent}
              source={source}
              remoteEnvironmentId={remoteEnvironmentId}
              hostDefaultTuiAgent={hostDefaultTuiAgent}
              hostDisabledTuiAgents={hostDisabledTuiAgents}
              modelDiscoveryCatalog={modelDiscoveryCatalog}
              draft={draftValue}
              draftScope={draftScope}
              disabled={isSavingTemplate}
              defaultAgentLabel={defaultAgentLabel}
              defaultAgentRunsPick={defaultAgentRunsPick}
              onAgentChange={(value) => onAgentChange(actionId, value)}
              onChange={(choice, agentArgs, edits) =>
                onTextModelChoiceChange?.(actionId, choice, agentArgs, edits)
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
      </div>
      <div className="mt-3 grid min-w-0 grid-cols-1 items-start gap-3">
        {isLaunchAction ? <div ref={setLaunchFields} className="min-w-0 empty:hidden" /> : null}
        {!isLaunchAction ? (
          <SourceControlActionOptionField
            label={t('auto.components.settings.AgentsPane.cfb3f35775', 'Arguments')}
            controlId={`${fieldIdPrefix}-arguments`}
          >
            <Input
              id={`${fieldIdPrefix}-arguments`}
              value={draftValue.agentArgs ?? ''}
              spellCheck={false}
              placeholder={agentArgsPlaceholder}
              onChange={(event) => onAgentArgsChange(actionId, event.target.value)}
              variant="code"
              className="h-8"
            />
          </SourceControlActionOptionField>
        ) : null}
        <div className="min-w-0 space-y-2">
          <Label variant="settings" htmlFor={`${fieldIdPrefix}-command-template`}>
            {t(
              'auto.components.settings.SourceControlAiActionRecipeDefaults.fb09da4345',
              'Command template'
            )}
          </Label>
          <textarea
            id={`${fieldIdPrefix}-command-template`}
            value={draftValue.commandInputTemplate}
            rows={3}
            spellCheck={false}
            aria-invalid={workContextWarningCode !== null || undefined}
            aria-describedby={workContextWarningCode ? workContextWarningId : undefined}
            onChange={(event) => onTemplateChange(actionId, event.target.value)}
            className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive"
          />
          <SourceControlTemplateWorkContextWarning
            id={workContextWarningId}
            code={workContextWarningCode}
          />
          <SourceControlActionVariableChips
            actionId={actionId}
            onInsert={(variable) => onAppendVariable(actionId, variable)}
          />
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {repoOverrideNote}
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted-foreground">
            {templateDirty
              ? t(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.817128d94e',
                  'Unsaved changes'
                )
              : t(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.9d3cc627f8',
                  'Saved'
                )}
          </p>
          <div className="flex items-center gap-2">
            {templateDirty ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  invalidateAgentPickerDrafts(draftScope)
                  onDiscard(actionId)
                }}
                disabled={isSavingTemplate}
              >
                {t(
                  'auto.components.settings.SourceControlAiActionRecipeDefaults.b3914ecbbc',
                  'Discard'
                )}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => onSave(actionId)}
              disabled={!templateDirty || isSavingTemplate || workContextWarningCode !== null}
            >
              {isSavingTemplate
                ? t(
                    'auto.components.settings.SourceControlAiActionRecipeDefaults.4f549a5fa8',
                    'Saving...'
                  )
                : t(
                    'auto.components.settings.SourceControlAiActionRecipeDefaults.d18d665e12',
                    'Save'
                  )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

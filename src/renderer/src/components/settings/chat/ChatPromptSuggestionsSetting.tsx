import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { CUSTOM_AGENT_ID } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { hasPromptSuggestionModelOverride } from '../../../../../shared/source-control/ai/generation/prompt-suggestion-generation'
import { resolveSourceControlAiForOperation } from '../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { CustomAgentCommandField } from '../source-control/CustomAgentCommandField'
import { SourceControlActionRecipeRow } from '../source-control/SourceControlActionRecipeRow'
import { useGlobalTextActionRecipeDraft } from '../source-control/use-global-text-action-recipe-draft'

type ChatPromptSuggestionsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
  title: string
  description: string
  promptSuggestionsEnabled: boolean
  onDirtyChange?: (dirty: boolean) => void
  forceVisible?: boolean
}

const NOOP_WRITE_AI_SETTINGS = async (): Promise<void> => {}

export function ChatPromptSuggestionsSetting({
  settings,
  updateSettings,
  writeSourceControlAiSettings = NOOP_WRITE_AI_SETTINGS,
  title,
  description,
  promptSuggestionsEnabled,
  onDirtyChange,
  forceVisible = false
}: ChatPromptSuggestionsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const fallbackEnabled = settings.nativeChatPromptSuggestionsFallback === true
  const {
    config,
    recipe,
    persisted,
    value,
    dirty,
    customCommand,
    customCommandDirty,
    isSaving,
    clearDirtyOnUnmount,
    updateDraft,
    updateCustomCommandDraft,
    discard,
    save,
    saveAgent,
    appendVariable
  } = useGlobalTextActionRecipeDraft({
    actionId: 'promptSuggestion',
    settings,
    writeSourceControlAiSettings,
    onDirtyChange,
    onSaveError: (error) => {
      console.error('Failed to save prompt suggestion recipe', error)
      toast.error(
        t(
          'settings.chat.promptSuggestions.saveFailed',
          'Could not save prompt suggestion settings.'
        )
      )
    }
  })

  const hasAgentArgs = Boolean(value.agentArgs?.trim())
  const hasModelOverride = hasPromptSuggestionModelOverride(value.modelChoice)
  const usesConfiguredCliAgent = hasAgentArgs || hasModelOverride
  const inheritedCustomCommand =
    usesConfiguredCliAgent && !recipe?.agentId && config.agentId === CUSTOM_AGENT_ID
  const cliRecipe = usesConfiguredCliAgent
    ? resolveSourceControlAiForOperation({
        settings: {
          ...settings,
          sourceControlAi: {
            ...config,
            actions: {
              ...config.actions,
              promptSuggestion: {
                ...recipe,
                ...value,
                ...(recipe?.agentId ? { agentId: null } : {})
              }
            }
          }
        },
        operation: 'promptSuggestion'
      })
    : null
  const cliAgent = cliRecipe?.ok ? cliRecipe.value.params.agentId : null
  const defaultAgentLabel =
    inheritedCustomCommand || cliAgent === CUSTOM_AGENT_ID
      ? t(
          'auto.components.settings.SourceControlAiActionRecipeDefaults.0740d30915',
          'Custom command'
        )
      : cliAgent
        ? getAgentLabel(cliAgent)
        : t('settings.chat.promptSuggestions.defaultAgent', 'Chat agent')

  return (
    <div className="space-y-2">
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={promptSuggestionsEnabled}
        ariaLabel={title}
        onChange={() => updateSettings({ nativeChatPromptSuggestions: !promptSuggestionsEnabled })}
      />
      <span ref={clearDirtyOnUnmount} />
      {promptSuggestionsEnabled || dirty ? (
        <div className="space-y-2 pl-4">
          {promptSuggestionsEnabled ? (
            <SettingsSwitchRow
              label={t(
                'settings.chat.promptSuggestions.fallbackTitle',
                'Suggest follow-ups for Antigravity and other agents'
              )}
              description={t(
                'settings.chat.promptSuggestions.fallbackDescription',
                'For agents without native prediction, run an opt-in request with an auxiliary model or custom command after each turn. Each guess is an extra request that counts toward the selected provider’s usage and may incur charges.'
              )}
              checked={fallbackEnabled}
              onChange={() =>
                updateSettings({ nativeChatPromptSuggestionsFallback: !fallbackEnabled })
              }
            />
          ) : null}
          {(promptSuggestionsEnabled && fallbackEnabled) || dirty ? (
            <SettingsGroupDisclosure forceOpen={dirty || isSaving || forceVisible}>
              <div className="space-y-3 pt-1 pb-2">
                {recipe?.agentId === CUSTOM_AGENT_ID ||
                cliAgent === CUSTOM_AGENT_ID ||
                inheritedCustomCommand ||
                customCommandDirty ? (
                  <CustomAgentCommandField
                    id="chat-prompt-suggestion-custom-command"
                    value={customCommand}
                    onChange={updateCustomCommandDraft}
                    description={t(
                      'settings.chat.promptSuggestions.customCommandDescription',
                      'Command line shared by recipes that select Custom command. Use {prompt} to pass the input as an argument; otherwise it is piped to stdin.'
                    )}
                  />
                ) : null}
                <SourceControlActionRecipeRow
                  actionId="promptSuggestion"
                  sectionId="chat-prompt-suggestions-agent"
                  source={config}
                  onTextModelChoiceChange={(_id, modelChoice, agentArgs, modelEdits) =>
                    updateDraft({ ...value, modelChoice, agentArgs, modelEdits })
                  }
                  writeSourceControlAiSettings={writeSourceControlAiSettings}
                  selectedAgent={recipe?.agentId ?? null}
                  defaultAgentLabel={defaultAgentLabel}
                  defaultAgentSupportText={
                    cliRecipe && !cliRecipe.ok
                      ? cliRecipe.error
                      : hasAgentArgs && hasModelOverride
                        ? t(
                            'settings.chat.promptSuggestions.clearCliArgumentsAndModel',
                            'Clear CLI arguments and model override to use each chat’s agent.'
                          )
                        : hasModelOverride
                          ? t(
                              'settings.chat.promptSuggestions.clearModelOverride',
                              'Clear model override to use each chat’s agent.'
                            )
                          : hasAgentArgs
                            ? t(
                                'settings.chat.promptSuggestions.clearCliArguments',
                                'Clear CLI arguments to use each chat’s agent.'
                              )
                            : undefined
                  }
                  defaultAgentArgsPlaceholder={
                    cliAgent
                      ? undefined
                      : t(
                          'settings.chat.promptSuggestions.cliArgumentsPlaceholder',
                          'Optional arguments for a configured suggestion agent'
                        )
                  }
                  draftValue={value}
                  baseValue={persisted}
                  hasUnsavedChanges={dirty}
                  isSavingTemplate={isSaving}
                  onAgentChange={(_id, selected) => void saveAgent(selected)}
                  onTemplateChange={(_id, template) =>
                    updateDraft({ ...value, commandInputTemplate: template })
                  }
                  onAgentArgsChange={(_id, agentArgs) => updateDraft({ ...value, agentArgs })}
                  onAppendVariable={(_id, variable) => appendVariable(variable)}
                  onDiscard={discard}
                  onSave={() => void save()}
                />
              </div>
            </SettingsGroupDisclosure>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

import type React from 'react'
import { useId } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { nativeChatShowsPromptSuggestions } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  type PromptSuggestionPredictorConfig
} from '../../../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { getCommitMessageAgentSpec } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

const PREDICTOR_AUTO_VALUE = 'auto'

function predictorOptionLabel(agentId: TuiAgent): string {
  if (agentId === 'claude') {
    return 'Claude (Haiku)'
  }
  if (agentId === 'antigravity') {
    return 'Antigravity'
  }
  return getCommitMessageAgentSpec(agentId)?.label ?? agentId
}

type ChatPromptSuggestionsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope: SettingsHostScope
  title: string
  description: string
}

export function ChatPromptSuggestionsSetting({
  settings,
  updateSettings,
  hostScope,
  title,
  description
}: ChatPromptSuggestionsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const predictorLabelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const masterEnabled = nativeChatShowsPromptSuggestions(settings)

  const isRemoteHost = hostScope.target.kind === 'environment'

  const fallback = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'nativeChatPromptSuggestionsFallback',
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const predictor = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'nativeChatPromptSuggestionPredictor',
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const fallbackEnabled = fallback.setting.state === 'ready' && fallback.setting.value === true
  const showHostControls = masterEnabled || isRemoteHost
  const currentPredictor: PromptSuggestionPredictorConfig =
    predictor.setting.state === 'ready' ? predictor.setting.value : { mode: 'auto' }
  const predictorSelectValue =
    currentPredictor.mode === 'agent' ? currentPredictor.agentId : PREDICTOR_AUTO_VALUE

  const availableAgents: TuiAgent[] =
    hostScope.target.kind === 'local'
      ? HISTORY_CLEAN_SIDECAR_PREDICTORS.filter((agentId) =>
          isTuiAgentEnabled(agentId, settings.disabledTuiAgents)
        )
      : [...HISTORY_CLEAN_SIDECAR_PREDICTORS]
  const selectableAgents =
    currentPredictor.mode === 'agent' && !availableAgents.includes(currentPredictor.agentId)
      ? [...availableAgents, currentPredictor.agentId]
      : availableAgents

  const handlePredictorChange = (value: string): void => {
    if (value === PREDICTOR_AUTO_VALUE) {
      void predictor.update({ mode: 'auto' })
      return
    }
    const agentId = selectableAgents.find((candidate) => candidate === value)
    if (agentId) {
      void predictor.update({ mode: 'agent', agentId })
    }
  }

  return (
    <div>
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={masterEnabled}
        ariaLabel={title}
        onChange={() => updateSettings({ nativeChatPromptSuggestions: !masterEnabled })}
      />
      {showHostControls ? (
        <div className="ml-2 border-l border-border/60 pl-4">
          <SettingsSwitchRow
            label={t(
              'components.settings.nativeChat.promptSuggestionsFallbackTitle',
              'Suggest next prompt for other agents'
            )}
            description={
              fallback.setting.state === 'unsupported'
                ? getHostSettingUnsupportedNote(hostLabel, t)
                : isRemoteHost
                  ? t(
                      'components.settings.nativeChat.promptSuggestionsFallbackRemoteCopy',
                      'Predict follow-ups on {{host}} for Antigravity, OpenCode, Grok, and other ACP chats. Requires Suggested prompts to be enabled on {{host}}.',
                      { host: hostLabel }
                    )
                  : t(
                      'components.settings.nativeChat.promptSuggestionsFallbackCopy',
                      'Predict follow-ups for Antigravity, OpenCode, Grok, and other ACP chats using a fast sidecar request on an enabled agent.'
                    )
            }
            checked={fallbackEnabled}
            disabled={
              fallback.setting.state !== 'ready' ||
              fallback.readOnly ||
              !hostScope.available ||
              (hostScope.target.kind === 'local' &&
                settings.nativeChatPromptSuggestionsFallback === undefined)
            }
            ariaLabel={t(
              'components.settings.nativeChat.promptSuggestionsFallbackTitle',
              'Suggest next prompt for other agents'
            )}
            onChange={() => void fallback.update(!fallbackEnabled)}
          />
          {fallbackEnabled ? (
            <SettingsRow
              label={t(
                'components.settings.nativeChat.promptSuggestionsPredictorTitle',
                'Suggestion predictor'
              )}
              description={
                predictor.setting.state === 'unsupported'
                  ? getHostSettingUnsupportedNote(hostLabel, t)
                  : t(
                      'components.settings.nativeChat.promptSuggestionsPredictorCopy',
                      'Which enabled agent generates sidecar follow-ups when available. Claude and Codex chats always keep their native suggestions.'
                    )
              }
              labelId={predictorLabelId}
              control={
                <Select
                  value={predictorSelectValue}
                  disabled={
                    predictor.setting.state !== 'ready' ||
                    predictor.readOnly ||
                    !hostScope.available
                  }
                  onValueChange={handlePredictorChange}
                >
                  <SelectTrigger size="sm" className="min-w-44" aria-labelledby={predictorLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={PREDICTOR_AUTO_VALUE}>
                      {t(
                        'components.settings.nativeChat.promptSuggestionsPredictorAuto',
                        'Automatic (fastest available)'
                      )}
                    </SelectItem>
                    {selectableAgents.map((agentId) => {
                      const label = predictorOptionLabel(agentId)
                      const disabledAgent =
                        hostScope.target.kind === 'local' && !availableAgents.includes(agentId)
                      return (
                        <SelectItem key={agentId} value={agentId}>
                          {disabledAgent
                            ? t(
                                'components.settings.nativeChat.promptSuggestionsPredictorDisabled',
                                '{{agent}} (disabled)',
                                { agent: label }
                              )
                            : label}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              }
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

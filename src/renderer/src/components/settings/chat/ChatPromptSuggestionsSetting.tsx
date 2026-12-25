import type React from 'react'
import { useId } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  isTuiAgentEnabled,
  normalizeDisabledTuiAgents
} from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  NATIVE_CHAT_PROMPT_SUGGESTION_KEEP_CHOICES,
  nativeChatPromptSuggestionKeep,
  nativeChatShowsPromptSuggestions
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  type PromptSuggestionPredictorConfig
} from '../../../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting
} from '../../../../../shared/settings/host-owned-settings'
import { getCommitMessageAgentSpec } from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSetting
} from '../host-scope/use-host-setting'

const PREDICTOR_AUTO_VALUE = 'auto'

type RemotePromptSuggestionPredictorSnapshot = {
  value: PromptSuggestionPredictorConfig
  writable: boolean
  disabledTuiAgents: TuiAgent[]
}

function readRemotePromptSuggestionPredictor(
  reply: Readonly<Record<string, unknown>>
): RemotePromptSuggestionPredictorSnapshot | undefined {
  const value = readHostOwnedSetting(reply, 'nativeChatPromptSuggestionPredictor')
  if (value === undefined) {
    return undefined
  }
  return {
    value,
    writable: hostAcceptsSettingWrite(reply, 'nativeChatPromptSuggestionPredictor'),
    disabledTuiAgents: normalizeDisabledTuiAgents(reply.disabledTuiAgents)
  }
}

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
  const keepLabelId = useId()
  const predictorLabelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const masterEnabled = nativeChatShowsPromptSuggestions(settings)

  const isRemoteHost = hostScope.target.kind === 'environment'
  const updateFailedMessage = getHostSettingUpdateFailedMessage(hostLabel, t)

  const fallback = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'nativeChatPromptSuggestionsFallback',
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage
  })
  const remotePredictor = useServerSettingValue({
    environmentId:
      hostScope.target.kind === 'environment' && hostScope.available
        ? hostScope.target.environmentId
        : null,
    read: readRemotePromptSuggestionPredictor,
    updateFailedMessage
  })

  const predictorSetting: HostSetting<PromptSuggestionPredictorConfig> = isRemoteHost
    ? !hostScope.available
      ? { state: 'error' }
      : remotePredictor.setting.state === 'ready'
        ? { state: 'ready', value: remotePredictor.setting.value.value }
        : remotePredictor.setting
    : {
        state: 'ready',
        value: resolveHostOwnedSetting(settings, 'nativeChatPromptSuggestionPredictor')
      }
  const predictorReadOnly =
    isRemoteHost &&
    hostScope.available &&
    remotePredictor.setting.state === 'ready' &&
    !remotePredictor.setting.value.writable
  const disabledTuiAgents: readonly TuiAgent[] | undefined = isRemoteHost
    ? hostScope.available && remotePredictor.setting.state === 'ready'
      ? remotePredictor.setting.value.disabledTuiAgents
      : undefined
    : settings.disabledTuiAgents

  const fallbackEnabled = fallback.setting.state === 'ready' && fallback.setting.value === true
  const showHostControls = masterEnabled || isRemoteHost
  const currentPredictor: PromptSuggestionPredictorConfig =
    predictorSetting.state === 'ready' ? predictorSetting.value : { mode: 'auto' }
  const predictorSelectValue =
    currentPredictor.mode === 'agent' ? currentPredictor.agentId : PREDICTOR_AUTO_VALUE

  const availableAgents: TuiAgent[] = HISTORY_CLEAN_SIDECAR_PREDICTORS.filter((agentId) =>
    isTuiAgentEnabled(agentId, disabledTuiAgents)
  )
  const savedAgentId = currentPredictor.mode === 'agent' ? currentPredictor.agentId : null
  const savedPredictorDisabled =
    savedAgentId !== null && !isTuiAgentEnabled(savedAgentId, disabledTuiAgents)
  const selectableAgents =
    savedAgentId !== null && !availableAgents.includes(savedAgentId)
      ? [...availableAgents, savedAgentId]
      : availableAgents

  const updatePredictor = async (value: PromptSuggestionPredictorConfig): Promise<void> => {
    if (!isRemoteHost) {
      try {
        await updateSettingsOrThrow({ nativeChatPromptSuggestionPredictor: value })
      } catch (error) {
        toast.error(updateFailedMessage, { description: errorMessage(error) })
      }
      return
    }
    if (!hostScope.available) {
      return
    }
    const currentDisabled =
      remotePredictor.setting.state === 'ready'
        ? remotePredictor.setting.value.disabledTuiAgents
        : []
    await remotePredictor.update(
      { nativeChatPromptSuggestionPredictor: value },
      { value, writable: true, disabledTuiAgents: currentDisabled }
    )
  }

  const handlePredictorChange = (value: string): void => {
    if (value === PREDICTOR_AUTO_VALUE) {
      void updatePredictor({ mode: 'auto' })
      return
    }
    const agentId = availableAgents.find((candidate) => candidate === value)
    if (agentId) {
      void updatePredictor({ mode: 'agent', agentId })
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
      {masterEnabled ? (
        <div className="ml-2 border-l border-border/60 pl-4">
          <SettingsRow
            label={t(
              'components.settings.nativeChat.promptSuggestionKeepTitle',
              'Remove unused suggestions after'
            )}
            description={t(
              'components.settings.nativeChat.promptSuggestionKeepCopy',
              'Number of messages you send in the chat. Until then the suggestion stays above the message box, even while you type something else.'
            )}
            labelId={keepLabelId}
            control={
              <SettingsSegmentedControl
                size="sm"
                ariaLabelledBy={keepLabelId}
                value={nativeChatPromptSuggestionKeep(settings)}
                onChange={(value) => updateSettings({ nativeChatPromptSuggestionKeep: value })}
                options={NATIVE_CHAT_PROMPT_SUGGESTION_KEEP_CHOICES.map((value) => ({
                  value,
                  label:
                    value === 'never'
                      ? t('components.settings.nativeChat.promptSuggestionKeepNever', 'Never')
                      : value
                }))}
              />
            }
          />
        </div>
      ) : null}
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
                predictorSetting.state === 'unsupported'
                  ? getHostSettingUnsupportedNote(hostLabel, t)
                  : t(
                      'components.settings.nativeChat.promptSuggestionsPredictorCopy',
                      'Which enabled agent generates sidecar follow-ups when available. Claude and Codex chats always keep their native suggestions.'
                    )
              }
              note={
                predictorSetting.state === 'ready' &&
                savedPredictorDisabled &&
                currentPredictor.mode === 'agent' ? (
                  <p role="note" className="mt-1 select-text text-xs text-status-warning-text">
                    {isRemoteHost
                      ? t(
                          'components.settings.nativeChat.promptSuggestionsPredictorDisabledRemoteNote',
                          '{{agent}} is disabled on {{host}}. Sidecar suggestions are paused until you re-enable it or pick another predictor.',
                          { agent: predictorOptionLabel(currentPredictor.agentId), host: hostLabel }
                        )
                      : t(
                          'components.settings.nativeChat.promptSuggestionsPredictorDisabledNote',
                          '{{agent}} is disabled. Sidecar suggestions are paused until you re-enable it or pick another predictor.',
                          { agent: predictorOptionLabel(currentPredictor.agentId) }
                        )}
                  </p>
                ) : undefined
              }
              labelId={predictorLabelId}
              control={
                <Select
                  value={predictorSelectValue}
                  disabled={
                    predictorSetting.state !== 'ready' || predictorReadOnly || !hostScope.available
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
                      const disabledAgent = !isTuiAgentEnabled(agentId, disabledTuiAgents)
                      return (
                        <SelectItem key={agentId} value={agentId} disabled={disabledAgent}>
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

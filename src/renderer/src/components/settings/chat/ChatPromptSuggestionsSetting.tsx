import { useId, type JSX } from 'react'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  type PredictionPolicy,
  type PromptSuggestionPredictorConfig
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getHostSettingUnsupportedNote } from '../host-scope/use-host-setting'
import { PredictionActivity } from './PredictionActivity'
import { usePromptSuggestionHost } from './use-prompt-suggestion-host'

const PREDICTOR_AUTO_VALUE = 'auto'

function predictorOptionLabel(agentId: TuiAgent): string {
  return TUI_AGENT_DISPLAY_NAMES[agentId]
}

type ChatPromptSuggestionsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope: SettingsHostScope
  title: string
  description: string
}

function FallbackPredictorFields({
  state,
  policy
}: {
  state: ReturnType<typeof usePromptSuggestionHost>
  policy: PredictionPolicy
}) {
  const t = useTranslate()
  const predictorLabelId = useId()
  const {
    hostLabel,
    isRemoteHost,
    policyReadOnly,
    updatePolicy,
    predictorSetting,
    currentPredictor,
    predictorReadOnly,
    disabledTuiAgents,
    savedAgentId,
    model,
    key,
    host,
    route,
    available
  } = state
  const predictorSelectValue =
    currentPredictor.mode === 'agent' ? currentPredictor.agentId : PREDICTOR_AUTO_VALUE

  const availableAgents: TuiAgent[] = HISTORY_CLEAN_SIDECAR_PREDICTORS.filter((agentId) =>
    isTuiAgentEnabled(agentId, disabledTuiAgents)
  )
  const savedPredictorDisabled = savedAgentId !== null && !availableAgents.includes(savedAgentId)
  const savedPredictorUnavailable =
    savedAgentId !== null && !HISTORY_CLEAN_SIDECAR_PREDICTORS.some((id) => id === savedAgentId)
  const selectableAgents =
    savedAgentId !== null && !availableAgents.includes(savedAgentId)
      ? [...availableAgents, savedAgentId]
      : availableAgents

  // Changing the recipient and withdrawing the previous grant must be one host write.
  const updatePredictor = (value: PromptSuggestionPredictorConfig) => {
    void updatePolicy({ currentAgent: policy.currentAgent }, value)
  }

  const handlePredictorChange = (value: string): void => {
    if (value === PREDICTOR_AUTO_VALUE) {
      updatePredictor({ mode: 'auto' })
      return
    }
    const agentId = availableAgents.find((candidate) => candidate === value)
    if (agentId) {
      updatePredictor({ mode: 'agent', agentId })
    }
  }

  return (
    <>
      <SettingsRow
        label={t('components.settings.nativeChat.predictionFallbackAgent', 'Fallback agent')}
        description={
          predictorSetting.state === 'unsupported'
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : t(
                'components.settings.nativeChat.predictionFallbackCopy',
                'Automatic selection no longer tries other agents. Choose a fallback only if you want to share a summary.'
              )
        }
        note={
          predictorSetting.state === 'ready' &&
          savedPredictorDisabled &&
          currentPredictor.mode === 'agent' ? (
            <p role="note" className="mt-1 select-text text-xs text-status-warning-text">
              {savedPredictorUnavailable
                ? t(
                    'components.settings.prediction.unavailable',
                    'This host cannot use {{agent}} for fallback requests. Choose another agent or select No fallback.',
                    { agent: predictorOptionLabel(currentPredictor.agentId) }
                  )
                : isRemoteHost
                  ? t(
                      'components.settings.nativeChat.promptSuggestionsPredictorDisabledRemoteNote',
                      '{{agent}} is disabled on {{host}}. Sidecar suggestions are paused until you re-enable it or pick another predictor.',
                      {
                        agent: predictorOptionLabel(currentPredictor.agentId),
                        host: hostLabel
                      }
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
            disabled={predictorSetting.state !== 'ready' || predictorReadOnly || !available}
            onValueChange={handlePredictorChange}
          >
            <SelectTrigger size="sm" className="min-w-44" aria-labelledby={predictorLabelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={PREDICTOR_AUTO_VALUE}>
                {t('components.settings.nativeChat.predictionNoFallback', 'No fallback')}
              </SelectItem>
              {selectableAgents.map((agentId) => {
                const label = predictorOptionLabel(agentId)
                const disabledAgent = !availableAgents.includes(agentId)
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
      {currentPredictor.mode === 'agent' && !savedPredictorDisabled ? (
        <>
          <SettingsRow
            label={t('components.settings.prediction.model', 'Exact model ID')}
            description={
              model
                ? host && !route
                  ? t(
                      'components.settings.prediction.noRoute',
                      'Check that the agent is enabled and the model ID is valid. Fallbacks require an agent command without extra arguments or environment overrides.'
                    )
                  : undefined
                : t(
                    'components.settings.prediction.required',
                    'Enter a model ID to enable the fallback.'
                  )
            }
            control={
              <Input
                className="w-48"
                aria-label={t('components.settings.prediction.model', 'Exact model ID')}
                key={key}
                maxLength={160}
                defaultValue={model ?? ''}
                disabled={predictorReadOnly || !available}
                onBlur={(event) => {
                  const value = event.currentTarget.value.trim()
                  if (value !== (model ?? '')) {
                    updatePredictor({ ...currentPredictor, model: value || undefined })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
              />
            }
          />
          <SettingsSwitchRow
            label={t(
              'components.settings.prediction.consent',
              'Allow sending a summary to {{agent}}',
              {
                agent: predictorOptionLabel(currentPredictor.agentId)
              }
            )}
            description={t(
              'components.settings.prediction.consentHelp',
              'Uses the active account on {{host}}. Recent messages, file names, commands and errors may go to another provider.',
              { host: hostLabel }
            )}
            checked={!!route && policy.authorizedRoute === route}
            disabled={!route || !model || policyReadOnly}
            onChange={(allowed) =>
              void updatePolicy({
                ...policy,
                authorizedRoute: allowed ? route : undefined
              })
            }
          />
        </>
      ) : null}
    </>
  )
}

export function ChatPromptSuggestionsSetting({
  settings,
  updateSettings,
  hostScope,
  title,
  description
}: ChatPromptSuggestionsSettingProps): JSX.Element {
  const t = useTranslate()
  const state = usePromptSuggestionHost(settings, hostScope)
  const {
    masterEnabled,
    showHostControls,
    hostLabel,
    isRemoteHost,
    fallback,
    fallbackEnabled,
    policy,
    policyUnsupported,
    policyReadOnly,
    updatePolicy,
    activity
  } = state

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
              'components.settings.nativeChat.promptSuggestionsAdditionalTitle',
              'Allow additional predictions'
            )}
            description={
              fallback.setting.state === 'unsupported' || policyUnsupported
                ? getHostSettingUnsupportedNote(hostLabel, t)
                : isRemoteHost
                  ? t(
                      'components.settings.nativeChat.promptSuggestionsAdditionalRemoteCopy',
                      'Allow extra model requests on {{host}}. Usage may be billed.',
                      { host: hostLabel }
                    )
                  : t(
                      'components.settings.nativeChat.promptSuggestionsAdditionalCopy',
                      'Extra requests may use your quota or incur charges. Claude and Codex keep their native suggestions.'
                    )
            }
            checked={fallbackEnabled}
            disabled={
              (!policy && !fallbackEnabled) ||
              fallback.setting.state !== 'ready' ||
              fallback.readOnly ||
              !hostScope.available ||
              (hostScope.target.kind === 'local' &&
                settings.nativeChatPromptSuggestionsFallback === undefined)
            }
            ariaLabel={t(
              'components.settings.nativeChat.promptSuggestionsAdditionalTitle',
              'Allow additional predictions'
            )}
            onChange={() => void fallback.update(!fallbackEnabled)}
          />
          {fallbackEnabled && policy ? (
            <>
              <SettingsSwitchRow
                label={t('components.settings.prediction.useSession', 'Use the current agent')}
                description={t(
                  'components.settings.prediction.sessionHelp',
                  'Try a temporary request without tools. New chats load the extension when supported.'
                )}
                checked={policy.currentAgent}
                disabled={policyReadOnly}
                onChange={(currentAgent) => void updatePolicy({ ...policy, currentAgent })}
              />
              <FallbackPredictorFields state={state} policy={policy} />
            </>
          ) : null}
          {activity ? <PredictionActivity {...activity} /> : null}
        </div>
      ) : null}
    </div>
  )
}

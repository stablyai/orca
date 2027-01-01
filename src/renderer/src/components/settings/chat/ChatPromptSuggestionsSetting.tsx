import type React from 'react'
import { PredictionActivity } from './PredictionActivity'
import { Input } from '../../ui/input'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useEffect, useState, useId } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isTuiAgentEnabled,
  normalizeDisabledTuiAgents
} from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '#shared/errors/error-message'
import { nativeChatShowsPromptSuggestions } from '#shared/native-chat/settings/native-chat-appearance-settings'
import {
  HISTORY_CLEAN_SIDECAR_PREDICTORS,
  type PredictionPolicy,
  type PromptSuggestionPredictorConfig
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting
} from '#shared/settings/host-owned-settings'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSetting
} from '../host-scope/use-host-setting'

const PREDICTOR_AUTO_VALUE = 'auto'

type PredictorSnapshot = {
  value: PromptSuggestionPredictorConfig
  writable: boolean
  policy?: PredictionPolicy
  policyWritable: boolean
  disabledTuiAgents: TuiAgent[]
  route?: string
  report?: HostSettingsReply['predictionReport']
}

function readPredictorSnapshot(reply: HostSettingsReply): PredictorSnapshot | undefined {
  const value = readHostOwnedSetting(reply, 'nativeChatPromptSuggestionPredictor')
  if (value === undefined) {
    return undefined
  }
  return {
    value,
    policy: readHostOwnedSetting(reply, 'nativeChatPredictionPolicy'),
    policyWritable: hostAcceptsSettingWrite(reply, 'nativeChatPredictionPolicy'),
    report: reply.predictionReport,
    route: reply.predictionRoute,
    writable: hostAcceptsSettingWrite(reply, 'nativeChatPromptSuggestionPredictor'),
    disabledTuiAgents: normalizeDisabledTuiAgents(reply.disabledTuiAgents)
  }
}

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
    read: readPredictorSnapshot,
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
  const remote =
    isRemoteHost && hostScope.available && remotePredictor.setting.state === 'ready'
      ? remotePredictor.setting.value
      : undefined
  const policy = isRemoteHost
    ? remote?.policy
    : resolveHostOwnedSetting(settings, 'nativeChatPredictionPolicy')
  const policyUnsupported =
    isRemoteHost && (remote ? !policy : predictorSetting.state === 'unsupported')
  const policyReadOnly = isRemoteHost && !remote?.policyWritable
  const predictorReadOnly = policyReadOnly || (isRemoteHost && !remote?.writable)
  const disabledTuiAgents = isRemoteHost ? remote?.disabledTuiAgents : settings.disabledTuiAgents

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
  const model = currentPredictor.mode === 'agent' ? currentPredictor.model : undefined
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const [snapshot, setSnapshot] = useState<PredictorSnapshot>()
  const key = JSON.stringify([environmentId, savedAgentId, model])
  useEffect(() => {
    if (isRemoteHost || !hostScope.available || !showHostControls) {
      return
    }
    let live = true
    void callRuntimeRpc({ kind: 'local' }, 'settings.get')
      .then(({ settings }) => {
        if (live) {
          setSnapshot(readPredictorSnapshot(settings))
        }
      })
      .catch(() => {
        if (live) {
          setSnapshot(undefined)
        }
      })
    return () => {
      live = false
    }
  }, [
    isRemoteHost,
    key,
    hostScope.available,
    showHostControls,
    settings.activeClaudeManagedAccountId,
    settings.activeClaudeManagedAccountIdsByRuntime,
    settings.activeCodexManagedAccountId,
    settings.activeCodexManagedAccountIdsByRuntime,
    settings.disabledTuiAgents,
    settings.agentDefaultEnv,
    settings.agentCmdOverrides,
    settings.antigravityChatAuth
  ])
  const host = isRemoteHost ? remote : snapshot
  const route =
    hostScope.available &&
    host?.value.mode === 'agent' &&
    host.value.agentId === savedAgentId &&
    host.value.model === model
      ? host.route
      : undefined
  const report = hostScope.available ? host?.report : undefined
  const savedPredictorDisabled = savedAgentId !== null && !availableAgents.includes(savedAgentId)
  const savedPredictorUnavailable =
    savedAgentId !== null && !HISTORY_CLEAN_SIDECAR_PREDICTORS.some((id) => id === savedAgentId)
  const selectableAgents =
    savedAgentId !== null && !availableAgents.includes(savedAgentId)
      ? [...availableAgents, savedAgentId]
      : availableAgents

  const updatePolicy = async (
    next: PredictionPolicy,
    value?: PromptSuggestionPredictorConfig
  ): Promise<void> => {
    const patch = {
      nativeChatPredictionPolicy: next,
      ...(value ? { nativeChatPromptSuggestionPredictor: value } : {})
    }
    if (!isRemoteHost) {
      try {
        await updateSettingsOrThrow(patch)
      } catch (error) {
        toast.error(updateFailedMessage, { description: errorMessage(error) })
      }
    } else if (remote) {
      await remotePredictor.update(patch, {
        ...remote,
        policy: next,
        ...(value ? { value, route: undefined } : {})
      })
    }
  }

  // Changing the recipient and withdrawing the previous grant must be one host write.
  const updatePredictor = (value: PromptSuggestionPredictorConfig) => {
    if (policy) {
      void updatePolicy({ currentAgent: policy.currentAgent }, value)
    }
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
          ) : null}
          {fallbackEnabled && policy ? (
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
          ) : null}
          {fallbackEnabled &&
          policy &&
          currentPredictor.mode === 'agent' &&
          !savedPredictorDisabled ? (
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
                    disabled={predictorReadOnly || !hostScope.available}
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
          {report ? <PredictionActivity report={report} /> : null}
        </div>
      ) : null}
    </div>
  )
}

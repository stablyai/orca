import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '#shared/errors/error-message'
import { nativeChatShowsPromptSuggestions } from '#shared/native-chat/settings/native-chat-appearance-settings'
import type {
  PredictionPolicy,
  PromptSuggestionPredictorConfig
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting
} from '#shared/settings/host-owned-settings'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { HOST_SETTINGS_TIMEOUT_MS, readHostSettings } from '../host-scope/host-settings-read'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSetting
} from '../host-scope/use-host-setting'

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

function readPredictionSettings(target: SettingsHostScope['target']) {
  if (target.kind === 'environment') {
    const read = readHostSettings(target.environmentId, true)
    return read.result.finally(read.release)
  }
  return callRuntimeRpc(target, 'settings.get', undefined, { timeoutMs: HOST_SETTINGS_TIMEOUT_MS })
}

function useLocalPredictionSnapshot(settings: GlobalSettings, enabled: boolean, key: string) {
  const [snapshot, setSnapshot] = useState<PredictorSnapshot>()
  useEffect(() => {
    if (!enabled) {
      return
    }
    let live = true
    void readPredictionSettings({ kind: 'local' })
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
    enabled,
    key,
    settings.activeClaudeManagedAccountId,
    settings.activeClaudeManagedAccountIdsByRuntime,
    settings.activeCodexManagedAccountId,
    settings.activeCodexManagedAccountIdsByRuntime,
    settings.disabledTuiAgents,
    settings.agentDefaultEnv,
    settings.agentCmdOverrides,
    settings.antigravityChatAuth
  ])
  return snapshot
}

function usePredictionActivity(host: PredictorSnapshot | undefined, scope: SettingsHostScope) {
  const [refresh, setRefresh] = useState<{
    host: PredictorSnapshot
    report: PredictorSnapshot['report']
    state: 'loading' | 'ready' | 'error'
  }>()
  // A report read must never overwrite a concurrent settings edit or follow a host switch.
  const current = refresh?.host === host ? refresh : undefined
  const report = current ? current.report : host?.report
  if (!scope.available || !host?.policy) {
    return undefined
  }
  const { target } = scope
  return {
    report,
    refreshing: current?.state === 'loading',
    failed: current?.state === 'error',
    async onRefresh() {
      const request = { host, report, state: 'loading' as const }
      setRefresh(request)
      try {
        const { settings } = await readPredictionSettings(target)
        setRefresh((prev) =>
          prev === request ? { host, report: settings.predictionReport, state: 'ready' } : prev
        )
      } catch {
        setRefresh((prev) => (prev === request ? { host, report, state: 'error' } : prev))
      }
    }
  }
}

export function usePromptSuggestionHost(settings: GlobalSettings, hostScope: SettingsHostScope) {
  const t = useTranslate()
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
  const savedAgentId = currentPredictor.mode === 'agent' ? currentPredictor.agentId : null
  const model = currentPredictor.mode === 'agent' ? currentPredictor.model : undefined
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const key = JSON.stringify([environmentId, savedAgentId, model])
  const snapshot = useLocalPredictionSnapshot(
    settings,
    !isRemoteHost && hostScope.available && showHostControls,
    key
  )
  const host = isRemoteHost ? remote : snapshot
  const route =
    hostScope.available &&
    host?.value.mode === 'agent' &&
    host.value.agentId === savedAgentId &&
    host.value.model === model
      ? host.route
      : undefined
  const activity = usePredictionActivity(host, hostScope)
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

  return {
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
    activity,
    predictorSetting,
    currentPredictor,
    predictorReadOnly,
    disabledTuiAgents,
    savedAgentId,
    model,
    key,
    host,
    route,
    available: hostScope.available
  }
}

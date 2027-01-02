import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { getLocalExecutionHostLabel } from '../../../../../../shared/execution-host/execution-host'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  getCommitMessageAgentCapability,
  getCommitMessageAgentSpec,
  isNamingOnlyTextAgent
} from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { resolveExternalPermissionReviewerSelection } from '../../../../../../shared/settings/external-permission-reviewer-model-selection'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  getDiscoveredModels,
  getFreshAccountModelListing,
  getTextGenerationModels
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import { normalizeSourceControlAiSettings } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import type { SourceControlAiSettingsPatch } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import {
  DEFAULT_EXTERNAL_PERMISSION_REVIEWER_SETTINGS,
  type ExternalPermissionReviewerSettings
} from '../../../../../../shared/settings/external-permission-reviewer-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { usePickedSettingsHostName } from '../../host-scope/setting-scope-label'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../../host-scope/use-host-setting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { useTextActionModelDiscovery } from '../../source-control/text-actions/use-text-action-model-discovery'
import { ExternalPermissionReviewerFields } from './ExternalPermissionReviewerFields'

export function ExternalPermissionReviewerSetting({
  hostScope,
  settings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
}): React.JSX.Element {
  const hostKey =
    hostScope.target.kind === 'local' ? 'local' : `env:${hostScope.target.environmentId}`
  return (
    <ExternalPermissionReviewerSettingContent
      key={hostKey}
      hostScope={hostScope}
      settings={settings}
    />
  )
}

function ExternalPermissionReviewerSettingContent({
  hostScope,
  settings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = usePickedSettingsHostName() ?? getLocalExecutionHostLabel()
  const isLocalHost = hostScope.target.kind === 'local'
  const reviewer = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    localSettings: settings,
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t),
    settingKey: 'externalPermissionReviewer'
  })
  const catalog = useMemo(
    () =>
      getAgentCatalog().filter(
        (agent) =>
          agent.id !== 'copilot' &&
          Boolean(getCommitMessageAgentSpec(agent.id)) &&
          !isNamingOnlyTextAgent(agent.id)
      ),
    []
  )
  const persisted: ExternalPermissionReviewerSettings =
    'value' in reviewer.setting
      ? reviewer.setting.value
      : DEFAULT_EXTERNAL_PERMISSION_REVIEWER_SETTINGS
  const [pending, setPending] = useState<ExternalPermissionReviewerSettings | null>(null)
  const pendingRef = useRef<ExternalPermissionReviewerSettings | null>(null)
  const saveSeqRef = useRef(0)
  const [policyDraft, setPolicyDraft] = useState<string | null>(null)

  const current = pending ?? persisted
  const state = reviewer.readOnly ? 'read-only' : reviewer.setting.state
  const disabled = state !== 'ready' || !hostScope.available
  const statusNote =
    state === 'error' || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : state === 'unsupported' || state === 'read-only'
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : undefined

  const writeLocalDiscoveredModels = useCallback(
    async (patch: SourceControlAiSettingsPatch): Promise<void> => {
      if (!isLocalHost) {
        return
      }
      const latest = useAppStore.getState().settings ?? settings
      const config = normalizeSourceControlAiSettings(
        latest.sourceControlAi,
        latest.commitMessageAi
      )
      const resolved = typeof patch === 'function' ? patch(config) : patch
      await appStoreActions.updateSettings({ sourceControlAi: { ...config, ...resolved } })
    },
    [isLocalHost, settings]
  )
  const discovery = useTextActionModelDiscovery(
    LOCAL_COMMIT_MESSAGE_HOST_KEY,
    undefined,
    isLocalHost ? writeLocalDiscoveredModels : undefined
  )
  const triggerModelDiscovery = (agentId: string): void => {
    if (isLocalHost && isTuiAgent(agentId)) {
      discovery.discover(agentId)
    }
  }

  const save = (patch: Partial<ExternalPermissionReviewerSettings>): void => {
    const base = pendingRef.current ?? persisted
    const nextAgentId = (patch.agentId ?? base.agentId).trim()
    const nextModel = (patch.model !== undefined ? patch.model : (base.model ?? '')).trim()
    const nextThinking = (
      patch.thinkingLevel !== undefined ? patch.thinkingLevel : (base.thinkingLevel ?? '')
    ).trim()
    const nextPolicy = (patch.policy !== undefined ? patch.policy : (base.policy ?? '')).trim()
    const next: ExternalPermissionReviewerSettings = {
      enabled: patch.enabled ?? base.enabled,
      scope: patch.scope ?? base.scope,
      agentId: nextAgentId,
      ...(nextModel ? { model: nextModel } : {}),
      ...(nextThinking ? { thinkingLevel: nextThinking } : {}),
      ...(nextPolicy ? { policy: nextPolicy } : {})
    }
    const seq = ++saveSeqRef.current
    pendingRef.current = next
    setPending(next)
    void Promise.resolve(reviewer.update(next)).finally(() => {
      if (saveSeqRef.current === seq) {
        pendingRef.current = null
        setPending(null)
      }
    })
  }

  const defaultAgentId = catalog[0]?.id ?? 'codex'
  const selectedAgentId = current.agentId || defaultAgentId
  const sourceControlAi = useMemo(
    () => normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi),
    [settings.sourceControlAi, settings.commitMessageAi]
  )
  const { models, effectiveModel, autoModelLabel, hasFreshListing } = useMemo(() => {
    if (!isTuiAgent(selectedAgentId)) {
      return {
        models: [],
        effectiveModel: undefined,
        autoModelLabel: undefined,
        hasFreshListing: true
      }
    }
    const capability = getCommitMessageAgentCapability(selectedAgentId)
    if (!capability) {
      return {
        models: [],
        effectiveModel: undefined,
        autoModelLabel: undefined,
        hasFreshListing: true
      }
    }
    const freshListing = getFreshAccountModelListing(
      sourceControlAi,
      settings.commitMessageAi,
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      selectedAgentId
    )
    const discovered = freshListing
      ? null
      : getDiscoveredModels(
          sourceControlAi,
          settings.commitMessageAi,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          selectedAgentId
        )
    const listing = freshListing ?? (discovered && discovered.length > 0 ? discovered : null)
    const available =
      listing ??
      getTextGenerationModels(
        capability.models,
        sourceControlAi,
        settings.commitMessageAi,
        LOCAL_COMMIT_MESSAGE_HOST_KEY,
        selectedAgentId
      )
    const selectable = available.filter((entry) => entry.id !== 'default')
    const autoResolved = resolveExternalPermissionReviewerSelection({
      agentId: selectedAgentId,
      listing,
      availableModels: available,
      fallbackDefaultModelId: capability.defaultModelId
    })
    const active = resolveExternalPermissionReviewerSelection({
      agentId: selectedAgentId,
      explicitModel: current.model,
      listing,
      availableModels: available,
      fallbackDefaultModelId: capability.defaultModelId
    }).modelMeta
    const resolvedAutoLabel =
      autoResolved.model !== 'default'
        ? (autoResolved.modelMeta?.label ?? autoResolved.model)
        : undefined
    return {
      models: selectable,
      effectiveModel: active,
      autoModelLabel: resolvedAutoLabel,
      hasFreshListing: freshListing !== null
    }
  }, [current.model, selectedAgentId, settings.commitMessageAi, sourceControlAi])
  const refreshedForRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      !isLocalHost ||
      !current.enabled ||
      !isTuiAgent(selectedAgentId) ||
      hasFreshListing ||
      refreshedForRef.current === selectedAgentId
    ) {
      return
    }
    refreshedForRef.current = selectedAgentId
    discovery.discover(selectedAgentId)
  }, [current.enabled, discovery, hasFreshListing, isLocalHost, selectedAgentId])

  return (
    <SettingsGroup
      title={t('settings.agents.permissionReviewer.title', 'External permission reviewer')}
      description={
        statusNote ??
        t(
          'settings.agents.permissionReviewer.description',
          'Use another tool-free Orca agent to review permission prompts silently before alerting you.'
        )
      }
    >
      <div data-settings-row="" className="py-3">
        <SettingsSwitchRow
          label={t(
            'settings.agents.permissionReviewer.enableLabel',
            'Review permissions with an external agent'
          )}
          description={t(
            'settings.agents.permissionReviewer.enableDescription',
            'Security warnings, questions, plan mode, and unreadable reviewer replies always escalate to you.'
          )}
          checked={current.enabled}
          ariaLabel={t(
            'settings.agents.permissionReviewer.enableLabel',
            'Review permissions with an external agent'
          )}
          disabled={disabled}
          onChange={() => {
            const nextEnabled = !current.enabled
            const nextAgentId = current.agentId || defaultAgentId
            save({ enabled: nextEnabled, agentId: nextAgentId })
            if (nextEnabled) {
              triggerModelDiscovery(nextAgentId)
            }
          }}
        />
      </div>
      {current.enabled ? (
        <ExternalPermissionReviewerFields
          catalog={catalog}
          current={current}
          selectedAgentId={selectedAgentId}
          models={models}
          autoModelLabel={autoModelLabel}
          thinkingLevels={effectiveModel?.thinkingLevels ?? []}
          disabled={disabled}
          displayedPolicy={policyDraft ?? current.policy ?? ''}
          onPolicyDraftChange={setPolicyDraft}
          onPolicyCommit={() => {
            if (policyDraft !== null) {
              const value = policyDraft
              setPolicyDraft(null)
              save({ policy: value })
            }
          }}
          onDiscoverModels={triggerModelDiscovery}
          onSave={save}
        />
      ) : null}
    </SettingsGroup>
  )
}

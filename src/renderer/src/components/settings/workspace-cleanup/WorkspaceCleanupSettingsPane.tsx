import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  getDisabledWorkspaceCleanupRules,
  getRecommendedWorkspaceCleanupRules,
  isFullRecommendedCleanupEnabled
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-preset'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useWorkspaceCleanupHostRules } from './use-workspace-cleanup-host-rules'
import { useWorkspaceCleanupHostActivity } from './use-workspace-cleanup-host-activity'
import { WorkspaceCleanupAutomaticSection } from './workspace-cleanup-automatic-section'
import { WorkspaceCleanupManualSection } from './workspace-cleanup-manual-section'
import { WorkspaceCleanupActivitySection } from './workspace-cleanup-activity-section'
import { WorkspaceCleanupProtectionSection } from './workspace-cleanup-protection-section'
import { summarizeMatches } from './workspace-cleanup-preview-matches'
import { WorkspaceCleanupRuleRows } from './workspace-cleanup-rule-rows'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey
} from './workspace-cleanup-rule-keys'
import { WorkspaceCleanupRuleChangeDialog } from './workspace-cleanup-rule-change-dialog'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { useWorkspaceCleanupChangeFlow } from './use-workspace-cleanup-change-flow'
import { useWorkspaceCleanupRulePreviews } from './use-workspace-cleanup-rule-previews'

export function WorkspaceCleanupSettingsPane({
  hostScope,
  settings,
  updateSettings,
  botRuleOnly = false
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  botRuleOnly?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const owner = hostScope.target
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const { hostRules, readLatest, reload, update } = useWorkspaceCleanupHostRules(
    owner,
    settings,
    updateSettings
  )
  const rules = hostRules.state === 'ready' ? hostRules.rules : null
  const supportsBotWorkspaces = hostRules.state === 'ready' ? hostRules.supportsBotWorkspaces : true
  const { hostReport, preview, matchesCheck, cleaningUp, cleanUpNow, previewRules, adoptPreview } =
    useWorkspaceCleanupHostActivity(owner, botRuleOnly ? null : rules, supportsBotWorkspaces)
  const matches = useMemo(() => summarizeMatches(preview), [preview])
  const flow = useWorkspaceCleanupChangeFlow<WorkspaceCleanupRules, WorkspaceCleanupRules>({
    owner,
    readBaseline: readLatest,
    shouldPreview: (_latest, nextRules) => hasEnabledWorkspaceCleanupRule(nextRules),
    previewPair: (latest, nextRules) =>
      Promise.all([previewRules(nextRules), previewRules(latest)]),
    save: async (nextRules, nextPreview) => {
      const saved = await update(nextRules)
      if (saved && nextPreview) {
        adoptPreview(nextRules, nextPreview)
      }
      return saved
    }
  })
  const rulePreviews = useWorkspaceCleanupRulePreviews({
    scopeKey: owner.kind === 'environment' ? owner.environmentId : 'local',
    rules,
    busy: flow.busy,
    runPreview: previewRules
  })
  const search = getWorkspaceCleanupSettingsSearchParts()
  const report = hostReport.state === 'ready' ? hostReport.report : null
  // A project's own rules can keep the runner scheduled while every global rule is off.
  const anyRuleOn = rules
    ? hasEnabledWorkspaceCleanupRule(rules) || Boolean(report?.nextRunAt)
    : false

  if (!hostScope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  if (hostRules.state === 'unsupported' || hostReport.state === 'unsupported') {
    return (
      <p className="px-1 text-sm text-muted-foreground">
        {t(
          'components.settings.workspaceCleanup.unsupportedHost',
          'This host runs an Orca version without automatic cleanup. Update Orca on it to use these settings.'
        )}
      </p>
    )
  }
  if (hostRules.state === 'error') {
    return (
      <p className="px-1 text-sm text-muted-foreground">
        {t(
          'components.settings.workspaceCleanup.rulesLoadFailed',
          "Couldn't load this host's cleanup rules: {{error}}",
          { error: hostRules.message }
        )}{' '}
        <button
          type="button"
          onClick={reload}
          className="underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground"
        >
          {t('components.settings.workspaceCleanup.retry', 'Try again')}
        </button>
      </p>
    )
  }
  if (!rules || (botRuleOnly && !supportsBotWorkspaces)) {
    return null
  }
  const currentRules = rules

  const toggleRule = (key: WorkspaceCleanupRuleKey): void => {
    const enabled = !currentRules[key].enabled
    void flow
      .applyChange({
        buildNext: (latest) => setWorkspaceCleanupRuleEnabled(latest, key, enabled),
        request: () => (enabled ? { kind: 'enable', ruleTitle: search[key].title } : null),
        pendingKey: key,
        initialPhase: enabled ? 'checking' : 'saving'
      })
      .then((outcome) => flow.settleFocus(key, outcome))
  }

  const showManual = matchesSettingsSearch(query, [search.review])
  const showRuleRows = matchesSettingsSearch(query, [
    ...(supportsBotWorkspaces ? [search.botWorkspaces] : []),
    search.merged,
    search.unchanged,
    search.inactive,
    search.automationRuns,
    search.orchestrationWorkers
  ])
  const showProtection = matchesSettingsSearch(query, [search.keepIgnoredFiles])
  const showActivity = matchesSettingsSearch(query, [search.activity])

  const ruleRows = (
    <WorkspaceCleanupRuleRows
      rules={currentRules}
      botRule={botRuleOnly ? 'only' : supportsBotWorkspaces ? 'included' : 'hidden'}
      matches={matches}
      matchesCheck={matchesCheck}
      previewRule={rulePreviews}
      flushAdvanced
      operation={flow.operation}
      inactiveDraftKey={flow.unsavedChanges}
      onToggle={toggleRule}
      onChange={(change) =>
        void flow.applyChange({
          buildNext: change,
          request: () => ({ kind: 'change', ruleTitle: search.inactive.title }),
          pendingKey: 'inactive'
        })
      }
    />
  )
  const changeDialog = <WorkspaceCleanupRuleChangeDialog {...flow.dialogProps} />

  if (botRuleOnly) {
    return (
      <>
        <SettingsGroup>{ruleRows}</SettingsGroup>
        {changeDialog}
      </>
    )
  }
  const toggleAllCleanup = (enable: boolean): void => {
    const title = t(
      'components.settings.workspaceCleanup.automatic.masterTitle',
      'Automatic Orca cleanup'
    )
    void flow
      .applyChange({
        buildNext: (latest) =>
          enable
            ? getRecommendedWorkspaceCleanupRules(supportsBotWorkspaces)
            : getDisabledWorkspaceCleanupRules(latest),
        request: () => (enable ? { kind: 'enable', ruleTitle: title } : null),
        pendingKey: null,
        initialPhase: enable ? 'checking' : 'saving'
      })
      .then((outcome) => {
        if (
          enable &&
          outcome === 'saved' &&
          owner.kind === 'local' &&
          settings?.deleteOrcaChatsWithWorkspace !== true
        ) {
          void updateSettings({ deleteOrcaChatsWithWorkspace: true })
        }
      })
  }

  const allRecommendedOn = isFullRecommendedCleanupEnabled(currentRules, supportsBotWorkspaces)
  const rulesSummary = allRecommendedOn
    ? t(
        'components.settings.workspaceCleanup.automatic.summaryRecommended',
        'All recommended rules active'
      )
    : hasEnabledWorkspaceCleanupRule(currentRules)
      ? t('components.settings.workspaceCleanup.automatic.summaryCustom', 'Custom rules active')
      : t('components.settings.workspaceCleanup.automatic.summaryOff', 'All rules off')

  const presetRow = (
    <SettingsSwitchRow
      label={t(
        'components.settings.workspaceCleanup.automatic.masterTitle',
        'Automatic Orca cleanup'
      )}
      description={t(
        'components.settings.workspaceCleanup.automatic.masterDescription',
        'Automatically remove merged, unchanged, and 7-day inactive workspaces, finished bots and workers, chats of deleted workspaces, and disposable app caches. Uncommitted work and unmerged branches are always kept.'
      )}
      checked={hasEnabledWorkspaceCleanupRule(currentRules)}
      disabled={flow.busy}
      onChange={() => toggleAllCleanup(!hasEnabledWorkspaceCleanupRule(currentRules))}
    />
  )

  return (
    <>
      {showManual ? <WorkspaceCleanupManualSection /> : null}
      <WorkspaceCleanupAutomaticSection
        anyRuleOn={anyRuleOn}
        report={report}
        readAt={hostReport.state === 'ready' ? hostReport.readAt : 0}
        cleaningUp={cleaningUp}
        onCleanUpNow={() => void cleanUpNow()}
        showRules={showRuleRows}
        presetRow={presetRow}
        rulesSummary={rulesSummary}
        forceRulesOpen={Boolean(flow.operation.pending || flow.operation.failedKey)}
      >
        {ruleRows}
      </WorkspaceCleanupAutomaticSection>
      {showProtection ? (
        <WorkspaceCleanupProtectionSection
          keepIgnoredFiles={currentRules.keepWhen === 'any-local-files'}
          disabled={flow.busy}
          onToggleKeepIgnoredFiles={() => {
            const keepIgnored = currentRules.keepWhen !== 'any-local-files'
            void flow.applyChange({
              buildNext: (latest) => ({
                ...latest,
                keepWhen: keepIgnored ? 'any-local-files' : 'uncommitted'
              }),
              // Keeping more can only delete less; letting ignored files go asks first.
              request: () =>
                keepIgnored
                  ? null
                  : { kind: 'disable-ignored-files', ruleTitle: search.keepIgnoredFiles.title }
            })
          }}
        />
      ) : null}
      {showActivity ? <WorkspaceCleanupActivitySection hostReport={hostReport} /> : null}
      {changeDialog}
    </>
  )
}

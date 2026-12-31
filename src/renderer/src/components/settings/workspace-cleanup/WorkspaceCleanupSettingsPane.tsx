import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { matchesSettingsSearch } from '../search/settings-search'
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
  const {
    hostReport,
    preview,
    matchesCheck,
    cleaningUp,
    cleanUpNow,
    previewRules,
    adoptPreview,
    refreshMatches
  } = useWorkspaceCleanupHostActivity(owner, botRuleOnly ? null : rules, supportsBotWorkspaces)
  const [optionRevision, setOptionRevision] = useState(0)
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
    scopeKey: `${owner.kind === 'environment' ? owner.environmentId : 'local'}:${optionRevision}`,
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
    search.orchestrationWorkers,
    search.openBotItems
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
      >
        {ruleRows}
        <OpenBotItemsSetting
          key={owner.kind === 'environment' ? owner.environmentId : 'local'}
          hostScope={hostScope}
          settings={settings}
          updateSettings={updateSettings}
          disabled={flow.busy}
          onSaved={() => {
            refreshMatches()
            setOptionRevision((value) => value + 1)
          }}
        />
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

function OpenBotItemsSetting({
  hostScope,
  settings,
  updateSettings,
  disabled,
  onSaved
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  disabled: boolean
  onSaved: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useSettingsHostLabel(hostScope.target)
  const search = getWorkspaceCleanupSettingsSearchParts().openBotItems
  const [confirming, setConfirming] = useState(false)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'cleanUpWorkspacesWithOpenBotItems',
    localSettings: settings ?? {},
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  const save = async (value: boolean) => {
    if (await update(value)) {
      onSaved()
    }
  }
  return (
    <>
      <SearchableSetting {...search}>
        <SettingsSwitchRow
          label={search.title}
          description={
            setting.state === 'unsupported' || readOnly
              ? getHostSettingUnsupportedNote(host, t)
              : search.description
          }
          checked={enabled}
          disabled={disabled || readOnly || setting.state !== 'ready'}
          ariaLabel={search.title}
          onChange={() => (enabled ? void save(false) : setConfirming(true))}
        />
      </SearchableSetting>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>{search.title}?</DialogTitle>
            <DialogDescription>
              {t(
                'components.settings.workspaceCleanup.openBotItems.confirm',
                'This applies to all cleanup rules on this host, including custom project rules. Git-ignored files in a deleted workspace cannot be recovered.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              {t('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                void save(true)
              }}
            >
              {t('components.settings.workspaceCleanup.openBotItems.turnOn', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

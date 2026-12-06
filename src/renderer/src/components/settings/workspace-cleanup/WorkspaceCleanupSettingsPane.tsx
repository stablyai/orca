import { useMemo } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { hasEnabledWorkspaceCleanupRule } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { useWorkspaceCleanupHostRules } from './use-workspace-cleanup-host-rules'
import { useWorkspaceCleanupHostActivity } from './use-workspace-cleanup-host-activity'
import { WorkspaceCleanupAutomaticSection } from './workspace-cleanup-automatic-section'
import { WorkspaceCleanupManualSection } from './workspace-cleanup-manual-section'
import { WorkspaceCleanupActivitySection } from './workspace-cleanup-activity-section'
import { WorkspaceCleanupProtectionSection } from './workspace-cleanup-protection-section'
import { summarizeMatches } from './workspace-cleanup-preview-matches'
import { WorkspaceCleanupRuleRows } from './workspace-cleanup-rule-rows'
import { setWorkspaceCleanupRuleEnabled } from './workspace-cleanup-rule-keys'
import { WorkspaceCleanupRuleChangeDialog } from './workspace-cleanup-rule-change-dialog'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { useWorkspaceCleanupRulesDraft } from './use-workspace-cleanup-rules-draft'
import { WorkspaceCleanupApplyChanges } from './workspace-cleanup-apply-changes'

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
  const updateWorktreeMeta = useAppStore((state) => state.updateWorktreeMeta)
  const { hostRules, readLatest, reload, update } = useWorkspaceCleanupHostRules(
    owner,
    settings,
    updateSettings
  )
  const rules = hostRules.state === 'ready' ? hostRules.rules : null
  const supportsBotWorkspaces = hostRules.state === 'ready' ? hostRules.supportsBotWorkspaces : true
  const supportsDiscardLocalChanges =
    hostRules.state === 'ready' && hostRules.supportsDiscardLocalChanges
  const activity = useWorkspaceCleanupHostActivity(
    owner,
    botRuleOnly ? null : rules,
    supportsBotWorkspaces,
    supportsDiscardLocalChanges
  )
  const { hostReport, preview, cleaningUp, cleanUpNow, previewRules, adoptPreview } = activity
  const matches = useMemo(() => summarizeMatches(preview), [preview])
  const draft = useWorkspaceCleanupRulesDraft({
    ownerKey: owner.kind === 'environment' ? owner.environmentId : 'local',
    rules,
    readLatest,
    previewRules,
    save: async (next, checked, expected) => {
      const saved = await update(next, expected)
      if (saved && checked) {
        adoptPreview(next, checked)
      }
      return saved
    },
    pinRows: async (rows, isCurrent) => {
      for (const row of rows) {
        if (!isCurrent()) {
          return false
        }
        const result = await updateWorktreeMeta(
          row.worktreeId,
          { isPinned: true },
          {
            executionHostId:
              owner.kind === 'environment'
                ? getRuntimeTargetHostId(owner)
                : (row.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
          }
        )
        if (!result.ok) {
          toast.error(
            t('components.settings.workspaceCleanup.pinFailed', "Couldn't keep {{name}}.", {
              name: row.displayName
            }),
            { description: result.error }
          )
          return false
        }
      }
      return true
    }
  })
  const search = getWorkspaceCleanupSettingsSearchParts()
  const report = hostReport.state === 'ready' ? hostReport.report : null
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
  const currentRules = draft.rules
  if (!currentRules || (botRuleOnly && !supportsBotWorkspaces)) {
    return null
  }
  const showManual = matchesSettingsSearch(query, [search.review])
  const showRuleRows = matchesSettingsSearch(query, [
    search.merged,
    search.unchanged,
    search.inactive,
    search.automationRuns,
    search.orchestrationWorkers
  ])
  const showProtection = matchesSettingsSearch(query, [
    search.keepIgnoredFiles,
    ...(supportsDiscardLocalChanges ? [search.discardLocalChanges] : [])
  ])
  const showActivity = matchesSettingsSearch(query, [search.activity])
  const ruleRows = (
    <WorkspaceCleanupRuleRows
      rules={currentRules}
      botRule={botRuleOnly ? 'only' : 'hidden'}
      matches={draft.dirty ? undefined : matches}
      disabled={draft.saving}
      onToggle={(key) =>
        draft.edit((current) => setWorkspaceCleanupRuleEnabled(current, key, !current[key].enabled))
      }
      onChange={draft.edit}
    />
  )
  const applyChanges = (
    <WorkspaceCleanupApplyChanges
      dirty={draft.dirty}
      checking={draft.checking}
      saving={draft.saving}
      onApply={() => void draft.apply()}
      onReset={draft.reset}
    />
  )
  const changeDialog = (
    <WorkspaceCleanupRuleChangeDialog
      request={draft.request}
      onCancel={draft.cancelReview}
      onConfirm={draft.confirm}
    />
  )
  if (botRuleOnly) {
    return (
      <>
        <SettingsGroup>{ruleRows}</SettingsGroup>
        {applyChanges}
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
      </WorkspaceCleanupAutomaticSection>
      {showProtection ? (
        <WorkspaceCleanupProtectionSection
          keepIgnoredFiles={currentRules.keepWhen === 'any-local-files'}
          disabled={draft.saving}
          onToggleKeepIgnoredFiles={() =>
            draft.edit((current) => ({
              ...current,
              keepWhen: current.keepWhen === 'any-local-files' ? 'uncommitted' : 'any-local-files'
            }))
          }
          discardLocalChanges={currentRules.inactive.discardLocalChanges === true}
          supportsDiscardLocalChanges={supportsDiscardLocalChanges}
          onToggleDiscardLocalChanges={() =>
            draft.edit((current) => ({
              ...current,
              inactive: {
                ...current.inactive,
                discardLocalChanges: current.inactive.discardLocalChanges !== true
              }
            }))
          }
        />
      ) : null}
      {applyChanges}
      {showActivity ? <WorkspaceCleanupActivitySection hostReport={hostReport} /> : null}
      {changeDialog}
    </>
  )
}

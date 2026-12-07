import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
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
import { WorkspaceCleanupUnattendedDeletionRow } from './workspace-cleanup-unattended-deletion-row'
import { newRemovals, summarizeMatches } from './workspace-cleanup-preview-matches'
import {
  WorkspaceCleanupRuleRows,
  type WorkspaceCleanupRulePhase
} from './workspace-cleanup-rule-rows'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey
} from './workspace-cleanup-rule-keys'
import {
  WorkspaceCleanupRuleChangeDialog,
  type WorkspaceCleanupRuleChangeRequest
} from './workspace-cleanup-rule-change-dialog'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  useWorkspaceCleanupRuleFocus,
  type WorkspaceCleanupChangeOutcome
} from './use-workspace-cleanup-rule-focus'

type RulesChange = (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules

type ChangeRequest = Omit<WorkspaceCleanupRuleChangeRequest, 'rows'>

type PendingChange = WorkspaceCleanupRuleChangeRequest & { change: RulesChange }

/** A rule turn-on whose check failed; Try again runs the same change against fresh rules. */
type FailedCheck = { key: WorkspaceCleanupRuleKey; change: RulesChange; request: ChangeRequest }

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
  const { hostReport, preview, cleaningUp, cleanUpNow, previewRules, adoptPreview } =
    useWorkspaceCleanupHostActivity(owner, botRuleOnly ? null : rules, supportsBotWorkspaces)
  const matches = useMemo(() => summarizeMatches(preview), [preview])
  const [pending, setPending] = useState<{
    key: WorkspaceCleanupRuleKey
    phase: WorkspaceCleanupRulePhase
  } | null>(null)
  const [failedCheck, setFailedCheck] = useState<FailedCheck | null>(null)
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null)
  // The rule switch that gets focus back when the confirm dialog closes.
  const [returnTargetKey, setReturnTargetKey] = useState<WorkspaceCleanupRuleKey | null>(null)
  // One change at a time: a second one built while the first previews would start from stale rules.
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  // A change still previewing when the pane unmounts must not write over what came after it.
  const mountedRef = useMountedRef()
  const { registerSwitch, focusRule, settleFocus } = useWorkspaceCleanupRuleFocus(mountedRef)
  // Resets the Inactive fields after a change that was not saved, so they show the saved value.
  const [unsavedChanges, setUnsavedChanges] = useState(0)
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

  const finishChange = (saved: boolean): void => {
    busyRef.current = false
    setBusy(false)
    setPending(null)
    if (!saved) {
      setUnsavedChanges((count) => count + 1)
    }
  }

  /**
   * The runner acts within seconds of a rule change, so a change that would delete more asks first.
   * `request` is null for a change that can only delete less, such as turning a rule off.
   */
  const applyRules = async (
    change: RulesChange,
    request: ChangeRequest | null,
    pendingKey: WorkspaceCleanupRuleKey | null = null
  ): Promise<WorkspaceCleanupChangeOutcome> => {
    if (busyRef.current) {
      return 'busy'
    }
    busyRef.current = true
    setBusy(true)
    setFailedCheck(null)
    // Only turning a rule on shows its check; other changes show a spinner at the saved value.
    const enabling = request?.kind === 'enable' && pendingKey !== null
    setPending(pendingKey ? { key: pendingKey, phase: enabling ? 'checking' : 'saving' } : null)
    // Another client may have changed the rules since this page read them.
    const latest = await readLatest()
    if (!mountedRef.current) {
      return 'unmounted'
    }
    if (!latest) {
      finishChange(false)
      return 'host-unavailable'
    }
    const nextRules = change(latest)
    const checked =
      request && hasEnabledWorkspaceCleanupRule(nextRules)
        ? await previewNewRemovals(latest, nextRules, !enabling)
        : { rows: [], nextPreview: null }
    if (!mountedRef.current) {
      return 'unmounted'
    }
    if (!checked) {
      if (enabling && request) {
        setFailedCheck({ key: pendingKey, change, request })
      }
      finishChange(false)
      return 'check-failed'
    }
    if (request && (checked.rows.length > 0 || request.kind === 'disable-ignored-files')) {
      setPending(null)
      setReturnTargetKey(pendingKey)
      setPendingChange({ ...request, rows: checked.rows, change })
      return 'confirming'
    }
    if (enabling) {
      setPending({ key: pendingKey, phase: 'enabling' })
    }
    const saved = await saveRules(nextRules, checked.nextPreview)
    if (!mountedRef.current) {
      return 'unmounted'
    }
    finishChange(saved)
    return saved ? 'saved' : 'save-failed'
  }

  // The would-be rules' preview becomes the page's matches only once those rules are saved.
  const saveRules = async (
    nextRules: WorkspaceCleanupRules,
    nextPreview: WorkspaceCleanupPreview | null
  ): Promise<boolean> => {
    const saved = await update(nextRules)
    if (saved && nextPreview) {
      adoptPreview(nextRules, nextPreview)
    }
    return saved
  }

  /** Null when the preview failed; the toast says so unless the caller shows it inline. */
  const previewNewRemovals = async (
    latest: WorkspaceCleanupRules,
    nextRules: WorkspaceCleanupRules,
    toastOnFailure = true
  ): Promise<{
    rows: WorkspaceCleanupPreviewRow[]
    nextPreview: WorkspaceCleanupPreview
  } | null> => {
    // Read fresh: a cached baseline can predate files that now protect a workspace. Project rules
    // can delete with every global rule off, so the current rules are always read.
    const previews = await Promise.all([previewRules(nextRules), previewRules(latest)]).catch(
      (error: unknown) => {
        if (toastOnFailure) {
          toast.error(
            t(
              'components.settings.workspaceCleanup.previewFailed',
              "Couldn't check which workspaces this change matches."
            ),
            { description: errorMessage(error) }
          )
        }
        return null
      }
    )
    return previews
      ? { rows: newRemovals(previews[0], previews[1]), nextPreview: previews[0] }
      : null
  }

  const toggleRule = (key: WorkspaceCleanupRuleKey): void => {
    const enabled = !currentRules[key].enabled
    void applyRules(
      (latest) => setWorkspaceCleanupRuleEnabled(latest, key, enabled),
      enabled ? { kind: 'enable', ruleTitle: search[key].title } : null,
      key
    ).then((outcome) => settleFocus(key, outcome))
  }

  const retryCheck = (): void => {
    if (!failedCheck || busyRef.current) {
      return
    }
    const { key, change, request } = failedCheck
    // Try again unmounts once the retry starts; the switch holds focus through it.
    focusRule(key)
    void applyRules(change, request, key).then((outcome) => settleFocus(key, outcome))
  }

  const returnFocusAfterDialog = (event: Event): void => {
    if (returnTargetKey === null) {
      return
    }
    if (focusRule(returnTargetKey)) {
      event.preventDefault()
    }
    // The dialog can also close because the page swapped to a host error; keep the target then.
    if (pendingChange === null) {
      setReturnTargetKey(null)
    }
  }

  const cancelChange = (): void => {
    setPendingChange(null)
    finishChange(false)
  }

  const confirmChange = async (keep: WorkspaceCleanupPreviewRow[]): Promise<void> => {
    const change = pendingChange
    if (!change) {
      return
    }
    // The dialog can stay open a while: the rules may have moved, or a workspace aged past a rule.
    const latest = await readLatest()
    if (!latest || !mountedRef.current) {
      return
    }
    const nextRules = change.change(latest)
    const checked =
      change.kind === 'disable-ignored-files' && !hasEnabledWorkspaceCleanupRule(nextRules)
        ? { rows: [], nextPreview: null }
        : await previewNewRemovals(latest, nextRules)
    if (!checked || !mountedRef.current) {
      return
    }
    const listed = new Set(change.rows.map(workspaceCleanupRowKey))
    if (checked.rows.some((row) => !listed.has(workspaceCleanupRowKey(row)))) {
      setPendingChange({ ...change, rows: checked.rows })
      return
    }
    // Pinned workspaces are always kept, so Keep is a pin rather than a second keep list.
    for (const row of keep) {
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
        return
      }
    }
    if (!mountedRef.current) {
      return
    }
    if (await saveRules(nextRules, checked.nextPreview)) {
      setPendingChange(null)
      finishChange(true)
    }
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
    search.unattendedDeletion
  ])
  const showActivity = matchesSettingsSearch(query, [search.activity])

  const ruleRows = (
    <WorkspaceCleanupRuleRows
      rules={currentRules}
      botRule={botRuleOnly ? 'only' : 'hidden'}
      matches={matches}
      operation={{
        pending,
        failedKey: failedCheck?.key ?? null,
        returnTargetKey,
        busy,
        onRetry: retryCheck,
        switchRef: registerSwitch
      }}
      inactiveDraftKey={unsavedChanges}
      onToggle={toggleRule}
      onChange={(change) =>
        void applyRules(change, { kind: 'change', ruleTitle: search.inactive.title }, 'inactive')
      }
    />
  )
  const changeDialog = (
    <WorkspaceCleanupRuleChangeDialog
      request={pendingChange}
      onCancel={cancelChange}
      onConfirm={confirmChange}
      onCloseAutoFocus={returnFocusAfterDialog}
    />
  )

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
      </WorkspaceCleanupAutomaticSection>
      {showProtection ? (
        <WorkspaceCleanupProtectionSection
          keepIgnoredFiles={currentRules.keepWhen === 'any-local-files'}
          disabled={busy}
          onToggleKeepIgnoredFiles={() => {
            const keepIgnored = currentRules.keepWhen !== 'any-local-files'
            void applyRules(
              (latest) => ({
                ...latest,
                keepWhen: keepIgnored ? 'any-local-files' : 'uncommitted'
              }),
              // Keeping more can only delete less; letting ignored files go asks first.
              keepIgnored
                ? null
                : { kind: 'disable-ignored-files', ruleTitle: search.keepIgnoredFiles.title }
            )
          }}
        >
          <WorkspaceCleanupUnattendedDeletionRow
            hostScope={hostScope}
            settings={settings}
            updateSettings={updateSettings}
          />
        </WorkspaceCleanupProtectionSection>
      ) : null}
      {showActivity ? <WorkspaceCleanupActivitySection hostReport={hostReport} /> : null}
      {changeDialog}
    </>
  )
}

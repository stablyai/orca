import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSyncFirstSyncDialog } from './SettingsSyncFirstSyncDialog'
import { SettingsSyncStatusCard } from './SettingsSyncStatusCard'
import { SettingsSyncConfirmDialogs } from './SettingsSyncConfirmDialogs'
import { SettingsSyncConflictsSheet } from './SettingsSyncConflictsSheet'
import { SettingsSyncHistorySheet } from './SettingsSyncHistorySheet'
import { SettingsSyncOptionsGroup } from './SettingsSyncOptionsGroup'
import { getSettingsSyncSearchParts } from './settings-sync-search'
import { useSettingsSyncPaneState } from './use-settings-sync-pane-state'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'

export function SettingsSyncPane({
  initialStatus,
  defaultOptionsOpen = false
}: {
  /** Optional fixture override for visual tests; omitted in the live app. */
  initialStatus?: SettingsSyncStatus
  /** Optional fixture override to render the expandable options open. */
  defaultOptionsOpen?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStateValue((state) => state.settingsSearchQuery)
  const pickedHostName = usePickedSettingsHostName()
  const state = useSettingsSyncPaneState(initialStatus)

  if (!state.isFixture && !state.api) {
    return (
      <SettingsGroup bodyClassName="py-4">
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.settingsSync.unavailable',
            'Settings Sync is only available in the Orca desktop app.'
          )}
        </p>
      </SettingsGroup>
    )
  }

  const policyDisabled =
    state.status?.disabledByTeamPolicy === true || state.status?.state === 'policy-disabled'
  const hasSearch = searchQuery.trim().length > 0
  const search = getSettingsSyncSearchParts()
  const matchesOverview = matchesSettingsSearch(searchQuery, search.overview)
  const matchesCategories = matchesSettingsSearch(searchQuery, search.categories)
  const matchesIgnoredKeys = matchesSettingsSearch(searchQuery, search.ignoredKeys)
  const matchesLocalOnly = matchesSettingsSearch(searchQuery, search.localOnly)
  const matchesHistory = matchesSettingsSearch(searchQuery, search.history)
  const matchesUndo = matchesSettingsSearch(searchQuery, search.undo)
  const matchesClearCloud = matchesSettingsSearch(searchQuery, search.clearCloud)
  const showUndoRow = state.statusReady && Boolean(state.status?.canUndoLastSync) && matchesUndo
  // Keep local backup history accessible even when team policy disables cloud sync.
  const showHistoryRow =
    state.statusReady &&
    ((state.connected && !policyDisabled) || (state.status?.backupCount ?? 0) > 0) &&
    matchesHistory
  const showClearRow = state.statusReady && state.connected && matchesClearCloud
  const anySubgroupMatches =
    matchesCategories ||
    matchesIgnoredKeys ||
    matchesLocalOnly ||
    showHistoryRow ||
    showUndoRow ||
    showClearRow
  const showOverviewGroup = matchesOverview || !anySubgroupMatches

  return (
    <div className="space-y-6">
      {pickedHostName ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/25 px-3.5 py-2 text-xs text-muted-foreground">
          <span
            data-setting-scope="this-computer"
            className="inline-flex shrink-0 items-center rounded-full border border-border/40 bg-muted/40 px-1.5 py-0.5 text-3xs font-medium leading-none text-foreground"
          >
            {t('components.settings.hostScope.thisComputer', 'This computer')}
          </span>
          <span>
            {t(
              'settings.settingsSync.remoteHostNotice',
              'Settings Sync applies to this computer’s local Orca profile, not {{host}}.',
              { host: pickedHostName }
            )}
          </span>
        </div>
      ) : null}

      {showOverviewGroup ? (
        <SettingsSyncStatusCard
          authStatus={state.authStatus}
          status={state.status}
          statusReady={state.statusReady}
          isLoadingStatus={state.isLoadingStatus}
          loadFailed={state.loadFailed}
          connected={state.connected}
          canConnect={state.canConnect}
          enabled={state.enabled}
          isBusy={state.isBusy}
          busyAction={state.busyAction}
          allCategoriesOff={state.allCategoriesOff}
          onRetryLoad={state.loadInitialStatus}
          onSyncNow={() => void state.runSyncNow()}
          onEnable={() => void state.runEnable()}
          onDisable={() => void state.runDisable()}
          onOpenConflicts={() => state.setConflictsOpen(true)}
        />
      ) : null}

      {anySubgroupMatches ? (
        <SettingsSyncOptionsGroup
          defaultOptionsOpen={defaultOptionsOpen}
          hasSearch={hasSearch}
          statusReady={state.statusReady}
          connected={state.connected}
          policyDisabled={policyDisabled}
          isBusy={state.isBusy}
          busyAction={state.busyAction}
          pendingCategory={state.pendingCategory}
          allCategoriesOff={state.allCategoriesOff}
          categories={state.categories}
          deviceLabel={state.status?.deviceLabel?.trim() || null}
          ignoredKeys={state.status?.ignoredKeys ?? []}
          backupCount={state.status?.backupCount ?? 0}
          matchesCategories={matchesCategories}
          matchesIgnoredKeys={matchesIgnoredKeys}
          matchesLocalOnly={matchesLocalOnly}
          showHistoryRow={showHistoryRow}
          showUndoRow={showUndoRow}
          showClearRow={showClearRow}
          onToggleCategory={state.toggleCategory}
          onSaveDeviceLabel={state.runSetDeviceLabel}
          onSetIgnoredKeys={state.runSetIgnoredKeys}
          onOpenHistory={() => void state.openHistory()}
          onOpenUndo={() => {
            state.setUndoDialogError(null)
            state.setConfirmUndoOpen(true)
          }}
          onOpenClear={() => {
            state.setClearDialogError(null)
            state.setConfirmClearOpen(true)
          }}
        />
      ) : null}

      <SettingsSyncFirstSyncDialog
        choice={state.status?.pendingFirstSyncChoice ?? null}
        busy={state.busyAction === 'enable' || state.busyAction === 'cancel'}
        onSelectStrategy={state.runEnable}
        onCancel={() => void state.handleCancelFirstSync()}
      />

      <SettingsSyncConflictsSheet
        open={state.conflictsOpen}
        onOpenChange={state.setConflictsOpen}
        conflicts={state.status?.pendingConflicts ?? null}
        busy={state.busyAction === 'resolve'}
        onResolve={state.runResolveConflicts}
      />

      <SettingsSyncHistorySheet
        open={state.historyOpen}
        onOpenChange={state.setHistoryOpen}
        loading={state.historyLoading}
        busy={state.busyAction === 'restore'}
        cloudDisabled={!state.connected || policyDisabled}
        currentClientId={state.status?.clientId ?? null}
        backups={state.backups}
        backupsError={state.backupsError}
        cloudHistory={state.cloudHistory}
        cloudHistoryError={state.cloudHistoryError}
        onRetry={() => void state.openHistory()}
        onRestoreBackup={state.runRestoreBackup}
        onRestoreCloudRevision={state.runRestoreCloudRevision}
      />

      <SettingsSyncConfirmDialogs
        confirmUndoOpen={state.confirmUndoOpen}
        onUndoOpenChange={(open) => {
          state.setConfirmUndoOpen(open)
          if (!open) {
            state.setUndoDialogError(null)
          }
        }}
        undoBusy={state.busyAction === 'undo'}
        undoError={state.undoDialogError}
        onConfirmUndo={() => void state.runUndo()}
        confirmClearOpen={state.confirmClearOpen}
        onClearOpenChange={(open) => {
          state.setConfirmClearOpen(open)
          if (!open) {
            state.setClearDialogError(null)
          }
        }}
        clearBusy={state.busyAction === 'clear'}
        clearError={state.clearDialogError}
        onConfirmClear={() => void state.runClearCloud()}
      />
    </div>
  )
}

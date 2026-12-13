import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSyncConfirmDialogs } from './SettingsSyncConfirmDialogs'
import { SettingsSyncConflictsSheet } from './SettingsSyncConflictsSheet'
import { SettingsSyncExpandedBody } from './SettingsSyncExpandedBody'
import { SettingsSyncFirstSyncDialog } from './SettingsSyncFirstSyncDialog'
import { SettingsSyncHistorySheet } from './SettingsSyncHistorySheet'
import { SettingsSyncStatusCard } from './SettingsSyncStatusCard'
import { getSettingsSyncSearchParts } from './settings-sync-search'
import { useSettingsSyncPaneState } from './use-settings-sync-pane-state'
import type { SettingsSyncStatus } from '../../../../../shared/settings-sync/settings-sync-types'

export function SettingsSyncPane({
  initialStatus,
  defaultOptionsOpen = false
}: {
  /** Optional fixture override for visual tests; omitted in the live app. */
  initialStatus?: SettingsSyncStatus
  /** Optional fixture override to render the card expanded into its children. */
  defaultOptionsOpen?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStateValue((state) => state.settingsSearchQuery)
  const pickedHostName = usePickedSettingsHostName()
  const state = useSettingsSyncPaneState(initialStatus)
  const [expanded, setExpanded] = useState(defaultOptionsOpen)
  const [prevPausedAllOff, setPrevPausedAllOff] = useState(false)

  const pausedAllOff =
    state.statusReady && state.connected && state.enabled && state.allCategoriesOff
  // Auto-open once when the user turns off the last category, while still allowing collapse afterward.
  if (pausedAllOff !== prevPausedAllOff) {
    setPrevPausedAllOff(pausedAllOff)
    if (pausedAllOff) {
      setExpanded(true)
    }
  }

  if (!state.isFixture && !state.api) {
    return (
      <SettingsGroup bodyClassName="py-4">
        <p className="text-settings-detail text-muted-foreground">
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
  const matchesTurnOff = matchesSettingsSearch(searchQuery, search.turnOff)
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
  const showTurnOffRow =
    state.statusReady && state.connected && state.enabled && !policyDisabled && matchesTurnOff
  const anyChildMatches =
    showTurnOffRow ||
    matchesCategories ||
    (matchesIgnoredKeys && state.statusReady && state.connected && !policyDisabled) ||
    matchesLocalOnly ||
    showHistoryRow ||
    showUndoRow ||
    showClearRow

  // Searching the top-level feature name keeps all children available when expanded.
  const showAllChildren = !hasSearch || (matchesOverview && !anyChildMatches)
  const forceExpanded = hasSearch && anyChildMatches
  const isExpanded = expanded || forceExpanded

  return (
    <>
      <SettingsSyncStatusCard
        pickedHostName={pickedHostName}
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
        canExpand={showAllChildren || anyChildMatches}
        expanded={isExpanded}
        forceExpanded={forceExpanded}
        onToggleExpand={() => setExpanded((prev) => !prev)}
        onRetryLoad={state.loadInitialStatus}
        onSyncNow={() => void state.runSyncNow()}
        onEnable={() => void state.runEnable()}
        onOpenConflicts={() => state.setConflictsOpen(true)}
      >
        <SettingsSyncExpandedBody
          hasSearch={hasSearch}
          statusReady={state.statusReady}
          connected={state.connected}
          enabled={state.enabled}
          policyDisabled={policyDisabled}
          isBusy={state.isBusy}
          busyAction={state.busyAction}
          pendingCategory={state.pendingCategory}
          allCategoriesOff={state.allCategoriesOff}
          categories={state.categories}
          deviceLabel={state.status?.deviceLabel?.trim() || null}
          ignoredKeys={state.status?.ignoredKeys ?? []}
          backupCount={state.status?.backupCount ?? 0}
          matchesTurnOff={showAllChildren || matchesTurnOff}
          matchesCategories={showAllChildren || matchesCategories}
          matchesIgnoredKeys={showAllChildren || matchesIgnoredKeys}
          matchesLocalOnly={showAllChildren || matchesLocalOnly}
          showHistoryRow={
            state.statusReady &&
            ((state.connected && !policyDisabled) || (state.status?.backupCount ?? 0) > 0) &&
            (showAllChildren || matchesHistory)
          }
          showUndoRow={
            state.statusReady &&
            Boolean(state.status?.canUndoLastSync) &&
            (showAllChildren || matchesUndo)
          }
          showClearRow={
            state.statusReady && state.connected && (showAllChildren || matchesClearCloud)
          }
          onToggleCategory={state.toggleCategory}
          onSaveDeviceLabel={state.runSetDeviceLabel}
          onSetIgnoredKeys={state.runSetIgnoredKeys}
          onDisable={() => void state.runDisable()}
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
      </SettingsSyncStatusCard>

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
    </>
  )
}

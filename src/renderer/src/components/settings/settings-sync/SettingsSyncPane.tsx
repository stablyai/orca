import { FileCode2, History, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { SettingsSyncFirstSyncDialog } from './SettingsSyncFirstSyncDialog'
import { SettingsSyncStatusCard } from './SettingsSyncStatusCard'
import { SettingsSyncConfirmDialogs } from './SettingsSyncConfirmDialogs'
import { SettingsSyncConflictsSheet } from './SettingsSyncConflictsSheet'
import { SettingsSyncHistorySheet } from './SettingsSyncHistorySheet'
import { SettingsSyncInspectDialog } from './SettingsSyncInspectDialog'
import { SettingsSyncDeviceAndLocalOverrides } from './SettingsSyncIgnoredKeysSection'
import { getSyncCategoryLabel } from './settings-sync-format'
import { getSettingsSyncSearchParts } from './settings-sync-search'
import { useSettingsSyncPaneState } from './use-settings-sync-pane-state'
import type {
  SettingsSyncCategory,
  SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'

const KEYBINDINGS_FILENAME = 'keybindings.json'

export function SettingsSyncPane({
  initialStatus
}: {
  /** Optional fixture override for visual tests; omitted in the live app. */
  initialStatus?: SettingsSyncStatus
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

  const categoryRows: {
    key: SettingsSyncCategory
    label: string
    description: React.ReactNode
  }[] = [
    {
      key: 'appearance',
      label: getSyncCategoryLabel('appearance', t),
      description: t(
        'settings.settingsSync.category.appearanceDesc',
        'Theme, sidebar layout, app icon, status bar items, workspace statuses, and cards.'
      )
    },
    {
      key: 'terminal',
      label: getSyncCategoryLabel('terminal', t),
      description: t(
        'settings.settingsSync.category.terminalDesc',
        'Font size, cursor, built-in and custom terminal themes, scrollback, and per-OS input feel.'
      )
    },
    {
      key: 'editor',
      label: getSyncCategoryLabel('editor', t),
      description: t(
        'settings.settingsSync.category.editorDesc',
        'Auto-save, word wrap, minimap, diff view, source control, PR refresh, and branch naming.'
      )
    },
    {
      key: 'agents',
      label: getSyncCategoryLabel('agents', t),
      description: t(
        'settings.settingsSync.category.agentsDesc',
        'Default agent surface, provider overrides, chat appearance, cache timer, and prompts.'
      )
    },
    {
      key: 'workflows',
      label: getSyncCategoryLabel('workflows', t),
      description: t(
        'settings.settingsSync.category.workflowsDesc',
        'Link routing, new tab menus, notifications, dictation vocabulary, and UI experiments.'
      )
    },
    {
      key: 'keybindings',
      label: getSyncCategoryLabel('keybindings', t),
      description: (
        <>
          {t('settings.settingsSync.category.keybindingsDescPrefix', 'Custom overrides in')}{' '}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-2xs text-foreground">
            {KEYBINDINGS_FILENAME}
          </code>{' '}
          {t(
            'settings.settingsSync.category.keybindingsDescSuffix',
            'with separate macOS, Windows, and Linux bindings.'
          )}
        </>
      )
    }
  ]

  const policyDisabled =
    state.status?.disabledByTeamPolicy === true || state.status?.state === 'policy-disabled'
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
  const showRecoveryGroup = showHistoryRow || showUndoRow || showClearRow
  const anySubgroupMatches =
    matchesCategories || matchesIgnoredKeys || matchesLocalOnly || showRecoveryGroup
  const showOverviewGroup = matchesOverview || !anySubgroupMatches

  return (
    <div className="space-y-8">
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
          onOpenInspect={() => void state.openInspect()}
        />
      ) : null}

      {matchesCategories || matchesIgnoredKeys ? (
        <SettingsGroup
          title={t('settings.settingsSync.categoriesHeading', 'What to sync')}
          description={t(
            'settings.settingsSync.categoriesDescription',
            'Choose which portable categories sync on this computer. Turning one off keeps your cloud copy intact.'
          )}
        >
          {matchesCategories && state.statusReady && state.connected && state.allCategoriesOff ? (
            <p role="status" className="py-2.5 text-xs text-muted-foreground">
              {t(
                'settings.settingsSync.allCategoriesOffNotice',
                'All categories are off — syncing is paused. Turn on at least one category below.'
              )}
            </p>
          ) : null}
          {matchesCategories
            ? categoryRows.map((row) => (
                <SettingsSwitchRow
                  key={row.key}
                  label={row.label}
                  description={row.description}
                  checked={state.categories[row.key]}
                  disabled={
                    !state.statusReady ||
                    !state.connected ||
                    policyDisabled ||
                    state.busyAction !== null ||
                    state.pendingCategory !== null
                  }
                  onChange={() => void state.toggleCategory(row.key)}
                />
              ))
            : null}
          {matchesIgnoredKeys && state.statusReady && state.connected && !policyDisabled ? (
            <SettingsSyncDeviceAndLocalOverrides
              deviceLabel={state.status?.deviceLabel ?? null}
              ignoredKeys={state.status?.ignoredKeys ?? []}
              disabled={state.isBusy}
              onSaveDeviceLabel={state.runSetDeviceLabel}
              onSetIgnoredKeys={state.runSetIgnoredKeys}
            />
          ) : null}
        </SettingsGroup>
      ) : null}

      {matchesLocalOnly ? (
        <SettingsGroup
          title={t('settings.settingsSync.localOnlyHeading', 'Privacy & what stays local')}
        >
          <SettingsRow
            label={t('settings.settingsSync.inspectLabel', 'Synced payload preview')}
            description={t(
              'settings.settingsSync.inspectDesc',
              'Inspect the exact portable JSON and per-category size that Orca uploads to Orca Cloud.'
            )}
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void state.openInspect()}
              >
                <FileCode2 aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.inspectButton', 'Inspect synced data')}
              </Button>
            }
          />
          <SettingsGroupDisclosure
            label={t(
              'settings.settingsSync.localOnlyToggle',
              'Paths, secrets, accounts, permissions, and hardware settings never sync'
            )}
          >
            <div className="space-y-2 pb-3 text-xs leading-5 text-muted-foreground">
              <p>
                {t(
                  'settings.settingsSync.localOnlyDetail1',
                  'Never uploaded: workspace folders, projects and repos, shell paths, WSL distros, proxy URLs, API keys, cookies, AI provider accounts, and your computer hostname.'
                )}
              </p>
              <p>
                {t(
                  'settings.settingsSync.localOnlyDetail2',
                  'Security and execution boundaries stay per computer: agent permissions, workspace trust, plugin approvals, custom agent commands, quick commands, and OS-specific fonts.'
                )}
              </p>
            </div>
          </SettingsGroupDisclosure>
        </SettingsGroup>
      ) : null}

      {showRecoveryGroup ? (
        <SettingsGroup title={t('settings.settingsSync.recoveryHeading', 'Backups & cloud data')}>
          {showHistoryRow ? (
            <SettingsRow
              label={t('settings.settingsSync.historyLabel', 'Backups & cloud history')}
              description={t(
                'settings.settingsSync.historyDescription',
                'Browse automatic local snapshots and recent cloud versions to restore earlier settings.'
              )}
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!state.statusReady || state.isBusy}
                  onClick={() => void state.openHistory()}
                >
                  <History aria-hidden="true" className="size-3.5" />
                  {t('settings.settingsSync.historyButton', 'View history')}
                </Button>
              }
            />
          ) : null}
          {showUndoRow ? (
            <SettingsRow
              label={t('settings.settingsSync.undoLabel', 'Undo last sync')}
              description={t(
                'settings.settingsSync.undoDescription',
                'Restore settings saved before the last cloud pull and pause sync here.'
              )}
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!state.statusReady || state.isBusy}
                  onClick={() => {
                    state.setUndoDialogError(null)
                    state.setConfirmUndoOpen(true)
                  }}
                >
                  <RotateCcw aria-hidden="true" className="size-3.5" />
                  {t('settings.settingsSync.undoButton', 'Undo last sync')}
                </Button>
              }
            />
          ) : null}
          {showClearRow ? (
            <SettingsRow
              label={t('settings.settingsSync.clearCloudLabel', 'Delete cloud copy')}
              description={t(
                'settings.settingsSync.clearCloudDescription',
                'Remove your synced snapshot and cloud history from Orca Cloud and turn off sync across your computers. Local settings stay intact.'
              )}
              control={
                <Button
                  type="button"
                  variant="destructive-chip"
                  size="sm"
                  disabled={!state.statusReady || state.isBusy}
                  onClick={() => {
                    state.setClearDialogError(null)
                    state.setConfirmClearOpen(true)
                  }}
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                  {t('settings.settingsSync.clearCloudButton', 'Delete cloud copy')}
                </Button>
              }
            />
          ) : null}
        </SettingsGroup>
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

      <SettingsSyncInspectDialog
        open={state.inspectOpen}
        onOpenChange={state.setInspectOpen}
        loading={state.inspectLoading}
        data={state.inspectData}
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

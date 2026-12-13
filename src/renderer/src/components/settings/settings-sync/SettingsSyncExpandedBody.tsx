import { useState } from 'react'
import { History, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { SettingsSyncDeviceAndLocalOverrides } from './SettingsSyncIgnoredKeysSection'
import { getSyncCategoryLabel } from './settings-sync-format'
import type { SettingsSyncBusyAction } from './use-settings-sync-pane-state'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncCategory
} from '../../../../../shared/settings-sync/settings-sync-types'

export function SettingsSyncExpandedBody({
  hasSearch,
  statusReady,
  connected,
  enabled,
  policyDisabled,
  isBusy,
  busyAction,
  pendingCategory,
  allCategoriesOff,
  categories,
  deviceLabel,
  ignoredKeys,
  backupCount,
  matchesTurnOff,
  matchesCategories,
  matchesIgnoredKeys,
  matchesLocalOnly,
  showHistoryRow,
  showUndoRow,
  showClearRow,
  onToggleCategory,
  onSaveDeviceLabel,
  onSetIgnoredKeys,
  onDisable,
  onOpenHistory,
  onOpenUndo,
  onOpenClear
}: {
  hasSearch: boolean
  statusReady: boolean
  connected: boolean
  enabled: boolean
  policyDisabled: boolean
  isBusy: boolean
  busyAction: SettingsSyncBusyAction
  pendingCategory: SettingsSyncCategory | null
  allCategoriesOff: boolean
  categories: SettingsSyncCategories
  deviceLabel: string | null
  ignoredKeys: string[]
  backupCount: number
  matchesTurnOff: boolean
  matchesCategories: boolean
  matchesIgnoredKeys: boolean
  matchesLocalOnly: boolean
  showHistoryRow: boolean
  showUndoRow: boolean
  showClearRow: boolean
  onToggleCategory: (category: SettingsSyncCategory) => Promise<void>
  onSaveDeviceLabel: (label: string | null) => Promise<void>
  onSetIgnoredKeys: (keys: string[]) => Promise<void>
  onDisable: () => void
  onOpenHistory: () => void
  onOpenUndo: () => void
  onOpenClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [privacyDetailsOpen, setPrivacyDetailsOpen] = useState(false)

  const canShowDeviceSection = matchesIgnoredKeys && statusReady && connected && !policyDisabled
  const showTurnOffRow = matchesTurnOff && statusReady && connected && enabled && !policyDisabled
  const showRecoverySection = showHistoryRow || showUndoRow || showClearRow
  const showPrivacyDetails = privacyDetailsOpen || (hasSearch && matchesLocalOnly)

  const historyDescription =
    backupCount > 0
      ? t(
          'settings.settingsSync.historyDescriptionWithCount',
          '{{count}} local snapshots and recent cloud versions.',
          {
            count: backupCount,
            defaultValue_one: '1 local snapshot and recent cloud versions.'
          }
        )
      : t('settings.settingsSync.historyDescription', 'Local snapshots and recent cloud versions.')

  const recoverySummaryParts: string[] = []
  if (backupCount > 0) {
    recoverySummaryParts.push(
      t('settings.settingsSync.recoveryLocalBackupsCount', '{{count}} local snapshots', {
        count: backupCount,
        defaultValue_one: '1 local snapshot'
      })
    )
  }
  if (showHistoryRow && connected && !policyDisabled) {
    recoverySummaryParts.push(
      t('settings.settingsSync.recoveryCapabilityCloudHistory', 'Cloud history')
    )
  }
  if (showUndoRow) {
    recoverySummaryParts.push(t('settings.settingsSync.recoveryCapabilityUndo', 'Undo last sync'))
  }
  if (showClearRow) {
    recoverySummaryParts.push(
      t('settings.settingsSync.recoveryCapabilityDelete', 'Delete cloud copy')
    )
  }

  return (
    <div>
      {showTurnOffRow ? (
        <div className="border-t border-border">
          <SettingsRow
            label={t('settings.settingsSync.turnOffRowLabel', 'Sync on this computer')}
            description={t(
              'settings.settingsSync.turnOffRowDescription',
              'Your cloud settings are preserved.'
            )}
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={onDisable}
              >
                {t('settings.settingsSync.turnOff', 'Turn off')}
              </Button>
            }
          />
        </div>
      ) : null}

      {matchesCategories ? (
        <SettingsGroupSubsection
          title={
            connected
              ? t('settings.settingsSync.categoriesHeading', 'What to sync')
              : t('settings.settingsSync.whatSyncsHeading', 'What syncs')
          }
        >
          {!connected ? (
            <ul className="grid gap-x-6 gap-y-2 border-t border-border py-3.5 text-sm text-foreground sm:grid-cols-2">
              {SETTINGS_SYNC_CATEGORIES.map((category) => (
                <li key={category} className="truncate">
                  {getSyncCategoryLabel(category, t)}
                </li>
              ))}
            </ul>
          ) : (
            <>
              {statusReady && allCategoriesOff ? (
                <p
                  role="status"
                  className="border-t border-border py-2.5 text-settings-detail text-muted-foreground"
                >
                  {t(
                    'settings.settingsSync.allCategoriesOffNotice',
                    'All categories are off — syncing is paused.'
                  )}
                </p>
              ) : null}
              {SETTINGS_SYNC_CATEGORIES.map((category) => (
                <SettingsSwitchRow
                  key={category}
                  label={getSyncCategoryLabel(category, t)}
                  checked={categories[category]}
                  disabled={
                    !statusReady ||
                    policyDisabled ||
                    busyAction !== null ||
                    pendingCategory !== null
                  }
                  onChange={() => void onToggleCategory(category)}
                />
              ))}
            </>
          )}
        </SettingsGroupSubsection>
      ) : null}

      {canShowDeviceSection ? (
        <SettingsGroupSubsection
          title={t('settings.settingsSync.thisComputerHeading', 'This computer')}
        >
          <SettingsSyncDeviceAndLocalOverrides
            deviceLabel={deviceLabel}
            ignoredKeys={ignoredKeys}
            disabled={isBusy}
            onSaveDeviceLabel={onSaveDeviceLabel}
            onSetIgnoredKeys={onSetIgnoredKeys}
          />
        </SettingsGroupSubsection>
      ) : null}

      {showRecoverySection ? (
        <SettingsGroupDisclosure
          label={t('settings.settingsSync.recoveryHeading', 'Backups & cloud data')}
          summary={recoverySummaryParts.join(' · ') || undefined}
          forceOpen={hasSearch && showRecoverySection}
          flush
        >
          {showHistoryRow ? (
            <SettingsRow
              label={t('settings.settingsSync.historyLabel', 'History')}
              description={historyDescription}
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!statusReady || isBusy}
                  onClick={onOpenHistory}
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
                'Restore settings before the last pull and pause sync.'
              )}
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!statusReady || isBusy}
                  onClick={onOpenUndo}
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
                'Remove cloud snapshot and history. Local settings stay intact.'
              )}
              control={
                <Button
                  type="button"
                  variant="destructive-chip"
                  size="sm"
                  disabled={!statusReady || isBusy}
                  onClick={onOpenClear}
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                  {t('settings.settingsSync.clearCloudButton', 'Delete cloud copy')}
                </Button>
              }
            />
          ) : null}
        </SettingsGroupDisclosure>
      ) : null}

      {matchesLocalOnly ? (
        <div className="border-t border-border py-3 text-settings-detail text-muted-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldCheck aria-hidden="true" className="size-3.5 shrink-0" />
              <span>
                {t('settings.settingsSync.localOnlyToggle', 'Sensitive settings stay local.')}
              </span>
            </div>
            {!(hasSearch && matchesLocalOnly) ? (
              <Button
                type="button"
                variant="link-muted"
                size="inlineInherit"
                aria-expanded={showPrivacyDetails}
                onClick={() => setPrivacyDetailsOpen((open) => !open)}
              >
                {showPrivacyDetails
                  ? t('settings.settingsSync.hideExclusions', 'Hide exclusions')
                  : t('settings.settingsSync.viewExclusions', 'View exclusions')}
              </Button>
            ) : null}
          </div>
          <Collapse open={showPrivacyDetails} keepMounted>
            <div className="space-y-1.5 pt-2.5 pl-5.5 leading-5">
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
          </Collapse>
        </div>
      ) : null}
    </div>
  )
}

import { useState } from 'react'
import { History, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSyncDisclosure } from './SettingsSyncDisclosure'
import { SettingsSyncDeviceAndLocalOverrides } from './SettingsSyncIgnoredKeysSection'
import { getSyncCategoryLabel } from './settings-sync-format'
import type { SettingsSyncBusyAction } from './use-settings-sync-pane-state'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategories,
  type SettingsSyncCategory
} from '../../../../../shared/settings-sync/settings-sync-types'

export function SettingsSyncOptionsGroup({
  defaultOptionsOpen,
  hasSearch,
  statusReady,
  connected,
  policyDisabled,
  isBusy,
  busyAction,
  pendingCategory,
  allCategoriesOff,
  categories,
  deviceLabel,
  ignoredKeys,
  backupCount,
  matchesCategories,
  matchesIgnoredKeys,
  matchesLocalOnly,
  showHistoryRow,
  showUndoRow,
  showClearRow,
  onToggleCategory,
  onSaveDeviceLabel,
  onSetIgnoredKeys,
  onOpenHistory,
  onOpenUndo,
  onOpenClear
}: {
  defaultOptionsOpen: boolean
  hasSearch: boolean
  statusReady: boolean
  connected: boolean
  policyDisabled: boolean
  isBusy: boolean
  busyAction: SettingsSyncBusyAction
  pendingCategory: SettingsSyncCategory | null
  allCategoriesOff: boolean
  categories: SettingsSyncCategories
  deviceLabel: string | null
  ignoredKeys: string[]
  backupCount: number
  matchesCategories: boolean
  matchesIgnoredKeys: boolean
  matchesLocalOnly: boolean
  showHistoryRow: boolean
  showUndoRow: boolean
  showClearRow: boolean
  onToggleCategory: (category: SettingsSyncCategory) => Promise<void>
  onSaveDeviceLabel: (label: string | null) => Promise<void>
  onSetIgnoredKeys: (keys: string[]) => Promise<void>
  onOpenHistory: () => void
  onOpenUndo: () => void
  onOpenClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [optionsOpen, setOptionsOpen] = useState(defaultOptionsOpen)
  const [recoveryOpen, setRecoveryOpen] = useState(defaultOptionsOpen)

  const categoryRows: {
    key: SettingsSyncCategory
    label: string
    description: string
  }[] = [
    {
      key: 'appearance',
      label: getSyncCategoryLabel('appearance', t),
      description: t(
        'settings.settingsSync.category.appearanceDesc',
        'Theme, sidebar layout, app icon, and status bar.'
      )
    },
    {
      key: 'terminal',
      label: getSyncCategoryLabel('terminal', t),
      description: t(
        'settings.settingsSync.category.terminalDesc',
        'Font size, cursor, terminal themes, and scrollback.'
      )
    },
    {
      key: 'editor',
      label: getSyncCategoryLabel('editor', t),
      description: t(
        'settings.settingsSync.category.editorDesc',
        'Auto-save, word wrap, diff view, and branch naming.'
      )
    },
    {
      key: 'agents',
      label: getSyncCategoryLabel('agents', t),
      description: t(
        'settings.settingsSync.category.agentsDesc',
        'Default agent surface, chat appearance, and prompts.'
      )
    },
    {
      key: 'workflows',
      label: getSyncCategoryLabel('workflows', t),
      description: t(
        'settings.settingsSync.category.workflowsDesc',
        'Link routing, notifications, and dictation vocabulary.'
      )
    },
    {
      key: 'keybindings',
      label: getSyncCategoryLabel('keybindings', t),
      description: t(
        'settings.settingsSync.category.keybindingsDesc',
        'Custom shortcuts with separate macOS, Windows, and Linux bindings.'
      )
    }
  ]

  const canShowIgnoredSection = matchesIgnoredKeys && statusReady && connected && !policyDisabled
  const showOptionsDisclosure = matchesCategories || canShowIgnoredSection
  const showRecoveryDisclosure = showHistoryRow || showUndoRow || showClearRow
  const enabledCategoryCount = SETTINGS_SYNC_CATEGORIES.filter((cat) => categories[cat]).length
  const totalCategoryCount = SETTINGS_SYNC_CATEGORIES.length

  const optionsSummaryParts: string[] = []
  if (statusReady && connected && allCategoriesOff) {
    optionsSummaryParts.push(
      t('settings.settingsSync.optionsSummaryPaused', 'All categories off — syncing paused')
    )
  } else if (enabledCategoryCount === totalCategoryCount) {
    optionsSummaryParts.push(
      t('settings.settingsSync.optionsSummaryAllCategories', 'All {{total}} categories', {
        total: totalCategoryCount
      })
    )
  } else {
    optionsSummaryParts.push(
      t(
        'settings.settingsSync.optionsSummaryPartialCategories',
        '{{enabled}} of {{total}} categories',
        { enabled: enabledCategoryCount, total: totalCategoryCount }
      )
    )
  }
  if (deviceLabel) {
    optionsSummaryParts.push(deviceLabel)
  }
  if (ignoredKeys.length > 0) {
    optionsSummaryParts.push(
      t('settings.settingsSync.optionsSummaryIgnored', '{{count}} kept local', {
        count: ignoredKeys.length
      })
    )
  }

  // Build recovery summary strictly from capabilities actually available in the current state.
  const recoveryParts: string[] = []
  if (backupCount > 0) {
    recoveryParts.push(
      t('settings.settingsSync.recoveryLocalBackupsCount', '{{count}} local backups', {
        count: backupCount,
        defaultValue_one: '1 local backup'
      })
    )
  }
  if (showHistoryRow && connected && !policyDisabled) {
    recoveryParts.push(t('settings.settingsSync.recoveryCapabilityCloudHistory', 'Cloud history'))
  } else if (showHistoryRow && backupCount === 0) {
    recoveryParts.push(t('settings.settingsSync.recoveryCapabilityLocalBackups', 'Local snapshots'))
  }
  if (showUndoRow) {
    recoveryParts.push(t('settings.settingsSync.recoveryCapabilityUndo', 'Undo last sync'))
  }
  if (showClearRow) {
    recoveryParts.push(t('settings.settingsSync.recoveryCapabilityDelete', 'Delete cloud copy'))
  }

  const forceOptionsOpen =
    (hasSearch && showOptionsDisclosure) || (statusReady && connected && allCategoriesOff)

  return (
    <SettingsGroup>
      {showOptionsDisclosure ? (
        <SettingsSyncDisclosure
          label={t('settings.settingsSync.categoriesHeading', 'What to sync')}
          summary={optionsSummaryParts.join(' · ')}
          open={optionsOpen}
          onOpenChange={setOptionsOpen}
          forceOpen={forceOptionsOpen}
        >
          {matchesCategories && statusReady && connected && allCategoriesOff ? (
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
                  checked={categories[row.key]}
                  disabled={
                    !statusReady ||
                    !connected ||
                    policyDisabled ||
                    busyAction !== null ||
                    pendingCategory !== null
                  }
                  onChange={() => void onToggleCategory(row.key)}
                />
              ))
            : null}
          {canShowIgnoredSection ? (
            <SettingsSyncDeviceAndLocalOverrides
              deviceLabel={deviceLabel}
              ignoredKeys={ignoredKeys}
              disabled={isBusy}
              forceOpenIgnored={hasSearch && matchesIgnoredKeys}
              onSaveDeviceLabel={onSaveDeviceLabel}
              onSetIgnoredKeys={onSetIgnoredKeys}
            />
          ) : null}
        </SettingsSyncDisclosure>
      ) : null}

      {showRecoveryDisclosure ? (
        <SettingsSyncDisclosure
          label={t('settings.settingsSync.recoveryHeading', 'Backups & cloud data')}
          summary={recoveryParts.join(' · ')}
          open={recoveryOpen}
          onOpenChange={setRecoveryOpen}
          forceOpen={hasSearch && showRecoveryDisclosure}
        >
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
                'Restore settings saved before the last cloud pull and pause sync here.'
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
                'Remove your synced snapshot and cloud history from Orca Cloud and turn off sync across your computers. Local settings stay intact.'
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
        </SettingsSyncDisclosure>
      ) : null}

      {matchesLocalOnly ? (
        <SettingsSyncDisclosure
          label={t('settings.settingsSync.localOnlyHeading', 'Privacy & what stays local')}
          summary={t(
            'settings.settingsSync.localOnlyToggle',
            'Paths, secrets, accounts, permissions, and hardware settings never sync'
          )}
          forceOpen={hasSearch && matchesLocalOnly}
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
        </SettingsSyncDisclosure>
      ) : null}
    </SettingsGroup>
  )
}

import { useState } from 'react'
import { ChevronDown, ChevronRight, CloudDownload, CloudUpload } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncCategory,
  type SettingsSyncConflictChoice,
  type SettingsSyncDiffItem,
  type SettingsSyncPendingChoice,
  type SettingsSyncStrategy
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncDeviceLine, formatSyncValue, getSyncCategoryLabel } from './settings-sync-format'

function SettingsSyncFirstSyncDialogContent({
  choice,
  busy,
  onApply
}: {
  choice: SettingsSyncPendingChoice
  busy: boolean
  onApply: (
    strategy: SettingsSyncStrategy,
    resolutions?: Record<string, SettingsSyncConflictChoice>
  ) => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const diff = choice.diff
  const changedCategories = SETTINGS_SYNC_CATEGORIES.filter((cat) => diff.byCategory[cat] > 0)
  const remoteMetaLine = formatSyncDeviceLine(
    diff.remoteUpdatedBy,
    diff.remoteUpdatedAt,
    locale,
    null,
    t
  )

  const conflictItems = diff.items.filter((item) => item.kind === 'conflict')
  const [resolutions, setResolutions] = useState<Record<string, SettingsSyncConflictChoice>>({})
  const [expandedCategories, setExpandedCategories] = useState<
    Partial<Record<SettingsSyncCategory, boolean>>
  >(() => {
    const init: Partial<Record<SettingsSyncCategory, boolean>> = {}
    for (const item of conflictItems) {
      init[item.category] = true
    }
    if (Object.keys(init).length === 0) {
      for (const cat of changedCategories.length <= 2
        ? changedCategories
        : changedCategories.slice(0, 1)) {
        init[cat] = true
      }
    }
    return init
  })
  const [expandedAllCategories, setExpandedAllCategories] = useState<
    Partial<Record<SettingsSyncCategory, boolean>>
  >({})
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const remainingConflicts = choice.isLocalPristine
    ? 0
    : conflictItems.filter((item) => !resolutions[item.id]).length
  const setAllConflicts = (pick: SettingsSyncConflictChoice): void => {
    setResolutions(Object.fromEntries(conflictItems.map((item) => [item.id, pick])))
  }
  const runStrategy = async (
    strategy: SettingsSyncStrategy,
    perKeyResolutions?: Record<string, SettingsSyncConflictChoice>
  ): Promise<void> => {
    if (busy) {
      return
    }
    setErrorMessage(null)
    const err = await onApply(strategy, perKeyResolutions)
    if (err) {
      setErrorMessage(err)
    }
  }
  const toggleCategoryOpen = (cat: SettingsSyncCategory): void =>
    setExpandedCategories((prev) => ({ ...prev, [cat]: !prev[cat] }))
  const itemsByCategory = (cat: SettingsSyncCategory): SettingsSyncDiffItem[] =>
    diff.items.filter((item) => item.category === cat)

  return (
    <DialogContent size="review" scrollable busy={busy}>
      <DialogHeader>
        <DialogTitle>
          {choice.isLocalPristine
            ? t('settings.settingsSync.firstSync.pristineTitle', 'Apply your Orca cloud settings?')
            : t('settings.settingsSync.firstSync.title', 'Review settings differences')}
        </DialogTitle>
        <DialogDescription>
          {choice.isLocalPristine
            ? t(
                'settings.settingsSync.firstSync.pristineDescription',
                'This computer is using default settings. Applying your cloud copy will bring over your preferences and save a local backup first.'
              )
            : t(
                'settings.settingsSync.firstSync.reviewDescription',
                'Unique settings from both sides combine automatically. Choose which value to keep where they differ. A local backup is saved first.'
              )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              {t(
                'settings.settingsSync.firstSync.diffSummary',
                '{{count}} setting differences found',
                {
                  count: diff.totalDifferences,
                  defaultValue_one: '1 setting difference found'
                }
              )}
            </span>
            {remainingConflicts > 0 ? (
              <Badge variant="warning">
                {t('settings.settingsSync.firstSync.conflictCount', '{{count}} to choose', {
                  count: remainingConflicts,
                  defaultValue_one: '1 to choose'
                })}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {conflictItems.length > 0 && !choice.isLocalPristine ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => setAllConflicts('local')}
                >
                  {t('settings.settingsSync.conflicts.keepAllLocal', 'Keep all local')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => setAllConflicts('cloud')}
                >
                  {t('settings.settingsSync.conflicts.useAllCloud', 'Use all cloud')}
                </Button>
              </>
            ) : null}
            {remoteMetaLine ? (
              <span className="text-muted-foreground">{remoteMetaLine}</span>
            ) : null}
          </div>
        </div>

        <div className="divide-y divide-border/70 rounded-lg border border-border">
          {changedCategories.map((cat) => {
            const items = [...itemsByCategory(cat)].sort(
              (a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict')
            )
            const isOpen = expandedCategories[cat] === true
            const showAll = expandedAllCategories[cat] === true
            const visibleItems = showAll ? items : items.slice(0, 40)
            const unresolvedInCat = choice.isLocalPristine
              ? 0
              : items.filter((item) => item.kind === 'conflict' && !resolutions[item.id]).length
            return (
              <div key={cat}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggleCategoryOpen(cat)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs hover:bg-muted/40"
                >
                  <span className="flex items-center gap-2 font-medium text-foreground">
                    {isOpen ? (
                      <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                    )}
                    {getSyncCategoryLabel(cat, t)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    {unresolvedInCat > 0 ? (
                      <Badge variant="warning">
                        {t('settings.settingsSync.firstSync.conflictCount', '{{count}} to choose', {
                          count: unresolvedInCat,
                          defaultValue_one: '1 to choose'
                        })}
                      </Badge>
                    ) : null}
                    {cat === 'keybindings' && diff.otherOsKeybindingDiffs > 0 ? (
                      <Badge variant="compactMuted">
                        {t(
                          'settings.settingsSync.firstSync.otherOsKb',
                          '{{thisOs}} this OS · {{otherOs}} other OS',
                          {
                            thisOs: diff.thisOsKeybindingDiffs,
                            otherOs: diff.otherOsKeybindingDiffs
                          }
                        )}
                      </Badge>
                    ) : null}
                    <Badge variant="compactMuted">{diff.byCategory[cat]}</Badge>
                  </span>
                </button>
                {isOpen ? (
                  <div className="divide-y divide-border/50 border-t border-border/60 bg-muted/15 px-3.5">
                    {visibleItems.map((item) => {
                      const chosen = resolutions[item.id]
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <p className="truncate font-medium text-foreground">{item.label}</p>
                            <p className="truncate text-2xs text-muted-foreground">
                              {t(
                                'settings.settingsSync.firstSync.valueComparison',
                                'This computer: {{local}} → Cloud: {{cloud}}',
                                {
                                  local: formatSyncValue(item.localValue, t),
                                  cloud: formatSyncValue(item.remoteValue, t)
                                }
                              )}
                            </p>
                          </div>
                          {item.kind === 'conflict' && !choice.isLocalPristine ? (
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                aria-pressed={chosen === 'local'}
                                variant={chosen === 'local' ? 'default' : 'outline'}
                                disabled={busy}
                                onClick={() =>
                                  setResolutions((prev) => ({ ...prev, [item.id]: 'local' }))
                                }
                              >
                                {t('settings.settingsSync.keepLocal', 'This computer')}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                aria-pressed={chosen === 'cloud'}
                                variant={chosen === 'cloud' ? 'default' : 'outline'}
                                disabled={busy}
                                onClick={() =>
                                  setResolutions((prev) => ({ ...prev, [item.id]: 'cloud' }))
                                }
                              >
                                {t('settings.settingsSync.useCloud', 'Cloud')}
                              </Button>
                            </div>
                          ) : (
                            <Badge variant="compactMuted">
                              {item.kind === 'local-only'
                                ? t('settings.settingsSync.firstSync.keptLocal', 'Keep local')
                                : t('settings.settingsSync.firstSync.fromCloud', 'From cloud')}
                            </Badge>
                          )}
                        </div>
                      )
                    })}
                    {!showAll && items.length > 40 ? (
                      <div className="py-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            setExpandedAllCategories((prev) => ({ ...prev, [cat]: true }))
                          }
                        >
                          {t(
                            'settings.settingsSync.firstSync.showAllItems',
                            'Show all {{count}} changes',
                            { count: items.length }
                          )}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        <div className="rounded-lg border border-border/70 px-3.5 py-2">
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {advancedOpen ? (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-3.5" />
            )}
            {t('settings.settingsSync.firstSync.moreOptions', 'More options (replace whole side)')}
          </button>
          {advancedOpen ? (
            <div className="mt-2.5 flex flex-wrap gap-2 pb-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void runStrategy('use-cloud')}
              >
                <CloudDownload aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.firstSync.useCloudTitle', 'Replace local with cloud')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void runStrategy('use-local')}
              >
                <CloudUpload aria-hidden="true" className="size-3.5" />
                {t(
                  'settings.settingsSync.firstSync.useLocalTitle',
                  'Replace cloud with this computer'
                )}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {errorMessage ? <DialogError>{errorMessage}</DialogError> : null}

      <DialogFooter>
        <DialogCancel />
        <Button
          type="button"
          size="sm"
          disabled={busy || remainingConflicts > 0}
          onClick={() =>
            void runStrategy(
              choice.isLocalPristine ? 'use-cloud' : 'merge-prefer-cloud',
              choice.isLocalPristine ? undefined : resolutions
            )
          }
        >
          {busy ? <LoadingSpinner className="size-3.5" /> : null}
          {choice.isLocalPristine
            ? t('settings.settingsSync.firstSync.applyCloudCta', 'Apply cloud settings')
            : t('settings.settingsSync.firstSync.applyChangesCta', 'Apply changes')}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

export function SettingsSyncFirstSyncDialog({
  choice,
  busy,
  onSelectStrategy,
  onCancel
}: {
  choice: SettingsSyncPendingChoice | null
  busy: boolean
  onSelectStrategy: (
    strategy: SettingsSyncStrategy,
    resolutions?: Record<string, SettingsSyncConflictChoice>
  ) => Promise<string | null>
  onCancel: () => void
}): React.JSX.Element {
  return (
    <Dialog
      open={choice !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onCancel()
        }
      }}
    >
      {choice !== null ? (
        <SettingsSyncFirstSyncDialogContent
          key={`${choice.remoteSyncGeneration}:${choice.remoteRevision}:${choice.localFingerprint}:${choice.diff.totalDifferences}`}
          choice={choice}
          busy={busy}
          onApply={onSelectStrategy}
        />
      ) : null}
    </Dialog>
  )
}

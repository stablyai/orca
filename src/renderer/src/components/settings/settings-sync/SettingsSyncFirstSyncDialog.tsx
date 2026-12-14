import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CloudDownload, CloudUpload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncConflictChoice,
  type SettingsSyncPendingChoice,
  type SettingsSyncStrategy
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncDeviceLine } from './settings-sync-format'
import { SettingsSyncFirstSyncCategoryList } from './SettingsSyncFirstSyncCategoryList'
import { useDelayedFlag } from './use-settings-sync-pane-state'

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
  const firstChoiceRef = useRef<HTMLButtonElement>(null)
  const applyButtonRef = useRef<HTMLButtonElement>(null)
  const replaceCloudRef = useRef<HTMLButtonElement>(null)
  const replaceLocalRef = useRef<HTMLButtonElement>(null)
  const showBusySpinner = useDelayedFlag(busy)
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
  const firstConflictId = conflictItems[0]?.id ?? null
  const [resolutions, setResolutions] = useState<Record<string, SettingsSyncConflictChoice>>({})
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [pendingReplace, setPendingReplace] = useState<'use-cloud' | 'use-local' | null>(null)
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

  const totalChangesText = t('settings.settingsSync.firstSync.diffSummary', '{{count}} changes', {
    count: diff.totalDifferences,
    defaultValue_one: '1 change'
  })
  const choicesRemainingText = t(
    'settings.settingsSync.firstSync.choicesRemaining',
    '{{count}} need your choice',
    {
      count: remainingConflicts,
      defaultValue_one: '1 needs your choice'
    }
  )
  const summaryText =
    remainingConflicts > 0 ? `${totalChangesText} · ${choicesRemainingText}` : totalChangesText

  return (
    <DialogContent
      size="review"
      busy={busy}
      className="h-auto max-h-[min(80dvh,720px)]"
      onOpenAutoFocus={(event) => {
        const target =
          !choice.isLocalPristine && firstChoiceRef.current
            ? firstChoiceRef.current
            : applyButtonRef.current
        if (target && !target.disabled) {
          event.preventDefault()
          target.focus()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {choice.isLocalPristine
            ? t('settings.settingsSync.firstSync.pristineTitle', 'Apply your Orca cloud settings?')
            : t('settings.settingsSync.firstSync.title', 'Review sync changes')}
        </DialogTitle>
        <DialogDescription>
          {choice.isLocalPristine
            ? t(
                'settings.settingsSync.firstSync.pristineDescription',
                'This computer is using default settings. A local backup is saved before applying your cloud copy.'
              )
            : t(
                'settings.settingsSync.firstSync.reviewDescription',
                'Non-conflicting changes merge automatically. Choose which value to keep where they differ.'
              )}
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-foreground">{summaryText}</span>
          {remoteMetaLine ? <span className="text-muted-foreground">{remoteMetaLine}</span> : null}
        </div>
        {conflictItems.length > 0 && !choice.isLocalPristine ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="xs" disabled={busy}>
                {t('settings.settingsSync.firstSync.chooseForAll', 'Choose for all')}
                <ChevronDown aria-hidden="true" className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAllConflicts('local')}>
                {t('settings.settingsSync.conflicts.keepAllLocal', 'Keep all local')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAllConflicts('cloud')}>
                {t('settings.settingsSync.conflicts.useAllCloud', 'Use all cloud')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto scrollbar-sleek pr-1">
        <SettingsSyncFirstSyncCategoryList
          diff={diff}
          changedCategories={changedCategories}
          isLocalPristine={choice.isLocalPristine}
          firstConflictId={firstConflictId}
          firstChoiceRef={firstChoiceRef}
          busy={busy}
          resolutions={resolutions}
          onSelectResolution={(id, pick) => setResolutions((prev) => ({ ...prev, [id]: pick }))}
        />

        <div className="border-t border-border pt-2">
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => {
              setAdvancedOpen((v) => !v)
              setPendingReplace(null)
            }}
            className="flex w-full cursor-pointer items-center gap-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'size-3.5 transition-transform duration-200 ease-out motion-reduce:transition-none',
                advancedOpen && 'rotate-90'
              )}
            />
            {t('settings.settingsSync.firstSync.advancedOptions', 'Advanced options')}
          </button>
          <Collapse open={advancedOpen}>
            <div className="space-y-2.5 pt-2 text-xs">
              <p className="text-muted-foreground">
                {t(
                  'settings.settingsSync.firstSync.replaceWarning',
                  'Replace every synced setting on one side instead of merging. A local backup is saved first.'
                )}
              </p>
              {pendingReplace ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-status-warning-text">
                  <span>
                    {pendingReplace === 'use-cloud'
                      ? t(
                          'settings.settingsSync.firstSync.confirmReplaceLocal',
                          'Overwrite this computer’s synced settings with the cloud copy?'
                        )
                      : t(
                          'settings.settingsSync.firstSync.confirmReplaceCloud',
                          'Overwrite your Orca Cloud copy with this computer’s settings?'
                        )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        const prev = pendingReplace
                        setPendingReplace(null)
                        requestAnimationFrame(() => {
                          if (prev === 'use-cloud') {
                            replaceCloudRef.current?.focus()
                          } else {
                            replaceLocalRef.current?.focus()
                          }
                        })
                      }}
                    >
                      {t('common.cancel', 'Cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive-chip"
                      size="xs"
                      disabled={busy}
                      onClick={() => void runStrategy(pendingReplace)}
                    >
                      {t('settings.settingsSync.firstSync.confirmReplaceCta', 'Confirm replace')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    ref={replaceCloudRef}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setPendingReplace('use-cloud')}
                  >
                    <CloudDownload aria-hidden="true" className="size-3.5" />
                    {t('settings.settingsSync.firstSync.useCloudTitle', 'Replace local with cloud')}
                  </Button>
                  <Button
                    ref={replaceLocalRef}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setPendingReplace('use-local')}
                  >
                    <CloudUpload aria-hidden="true" className="size-3.5" />
                    {t(
                      'settings.settingsSync.firstSync.useLocalTitle',
                      'Replace cloud with this computer'
                    )}
                  </Button>
                </div>
              )}
            </div>
          </Collapse>
        </div>
      </div>

      {errorMessage ? <DialogError>{errorMessage}</DialogError> : null}

      <DialogFooter>
        <DialogCancel />
        <Button
          ref={applyButtonRef}
          type="button"
          size="sm"
          disabled={busy || remainingConflicts > 0 || pendingReplace !== null}
          onClick={() =>
            void runStrategy(
              choice.isLocalPristine ? 'use-cloud' : 'merge-prefer-cloud',
              choice.isLocalPristine ? undefined : resolutions
            )
          }
        >
          <span className="relative inline-grid place-items-center">
            <span className={showBusySpinner ? 'opacity-0' : undefined}>
              {choice.isLocalPristine
                ? t('settings.settingsSync.firstSync.applyCloudCta', 'Apply cloud settings')
                : t('settings.settingsSync.firstSync.applyChangesCta', 'Apply changes')}
            </span>
            {showBusySpinner ? <LoadingSpinner className="absolute size-3.5" /> : null}
          </span>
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

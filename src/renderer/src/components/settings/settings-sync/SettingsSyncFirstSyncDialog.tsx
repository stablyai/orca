import { useRef, useState } from 'react'
import { CloudDownload, CloudUpload, GitMerge } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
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
  type SettingsSyncPendingChoice,
  type SettingsSyncStrategy
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncDeviceLine, getSyncCategoryLabel } from './settings-sync-format'

const STRATEGY_CARD_CLASS =
  'flex w-full cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none'

function SettingsSyncFirstSyncDialogContent({
  choice,
  busy,
  onSelectStrategy
}: {
  choice: SettingsSyncPendingChoice
  busy: boolean
  onSelectStrategy: (strategy: SettingsSyncStrategy) => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const mergeButtonRef = useRef<HTMLButtonElement>(null)
  const [activeStrategy, setActiveStrategy] = useState<SettingsSyncStrategy | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const diff = choice.diff
  const changedCategories = SETTINGS_SYNC_CATEGORIES.filter((cat) => diff.byCategory[cat] > 0)
  const remoteMetaLine = formatSyncDeviceLine(diff.remoteUpdatedBy, diff.remoteUpdatedAt, locale)

  const choose = async (strategy: SettingsSyncStrategy): Promise<void> => {
    if (busy) {
      return
    }
    setActiveStrategy(strategy)
    setErrorMessage(null)
    try {
      const err = await onSelectStrategy(strategy)
      if (err) {
        setErrorMessage(err)
      }
    } finally {
      setActiveStrategy(null)
    }
  }

  return (
    <DialogContent
      size="list"
      scrollable
      busy={busy}
      onOpenAutoFocus={(event) => {
        const target = mergeButtonRef.current
        if (target && !target.disabled) {
          event.preventDefault()
          target.focus()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {t('settings.settingsSync.firstSync.title', 'Cloud settings already exist')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'settings.settingsSync.firstSync.description',
            'Your Orca account already has synced settings that differ from this computer. Choose how to combine them.'
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          {remoteMetaLine ? <span className="text-muted-foreground">{remoteMetaLine}</span> : null}
        </div>
        {changedCategories.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {changedCategories.map((cat) => (
              <Badge key={cat} variant="compactMuted">
                {getSyncCategoryLabel(cat, t)} ({diff.byCategory[cat]})
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      <div className="space-y-2">
        <button
          ref={mergeButtonRef}
          type="button"
          disabled={busy}
          onClick={() => void choose('merge-prefer-cloud')}
          className={STRATEGY_CARD_CLASS}
        >
          {busy && activeStrategy === 'merge-prefer-cloud' ? (
            <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground">
              <LoadingSpinner className="size-4" />
            </span>
          ) : (
            <GitMerge aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                {t('settings.settingsSync.firstSync.mergeTitle', 'Merge settings')}
              </span>
              <Badge variant="secondary">
                {t('settings.settingsSync.firstSync.recommended', 'Recommended')}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.settingsSync.firstSync.mergeDescription',
                'Keep unique preferences from both sides and prefer cloud values where they differ.'
              )}
            </p>
          </div>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void choose('use-cloud')}
          className={STRATEGY_CARD_CLASS}
        >
          {busy && activeStrategy === 'use-cloud' ? (
            <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground">
              <LoadingSpinner className="size-4" />
            </span>
          ) : (
            <CloudDownload
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="text-sm font-medium text-foreground">
              {t('settings.settingsSync.firstSync.useCloudTitle', 'Replace local with cloud')}
            </span>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.settingsSync.firstSync.useCloudDescription',
                'Apply your Orca account settings to this computer. A local backup is saved first.'
              )}
            </p>
          </div>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void choose('use-local')}
          className={STRATEGY_CARD_CLASS}
        >
          {busy && activeStrategy === 'use-local' ? (
            <span className="mt-0.5 inline-flex shrink-0 text-muted-foreground">
              <LoadingSpinner className="size-4" />
            </span>
          ) : (
            <CloudUpload
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="text-sm font-medium text-foreground">
              {t(
                'settings.settingsSync.firstSync.useLocalTitle',
                'Replace cloud with this computer'
              )}
            </span>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.settingsSync.firstSync.useLocalDescription',
                'Upload this computer’s portable settings to overwrite the cloud copy.'
              )}
            </p>
          </div>
        </button>
      </div>

      {errorMessage ? <DialogError>{errorMessage}</DialogError> : null}

      <DialogFooter>
        <DialogCancel />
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
  onSelectStrategy: (strategy: SettingsSyncStrategy) => Promise<string | null>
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
          key={`${choice.remoteRevision}:${choice.diff.totalDifferences}`}
          choice={choice}
          busy={busy}
          onSelectStrategy={onSelectStrategy}
        />
      ) : null}
    </Dialog>
  )
}

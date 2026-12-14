import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SettingsSyncConflictChoice,
  SettingsSyncPendingConflicts
} from '../../../../../shared/settings-sync/settings-sync-types'
import { formatSyncConflictPair, getSyncCategoryLabel } from './settings-sync-format'

function SettingsSyncConflictsSheetBody({
  conflicts,
  busy,
  onResolve,
  onClose
}: {
  conflicts: SettingsSyncPendingConflicts
  busy: boolean
  onResolve: (resolutions: Record<string, SettingsSyncConflictChoice>) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [choices, setChoices] = useState<Record<string, SettingsSyncConflictChoice>>(() => {
    const initial: Record<string, SettingsSyncConflictChoice> = {}
    for (const item of conflicts.items) {
      initial[item.id] = 'cloud'
    }
    return initial
  })

  const setAll = (choice: SettingsSyncConflictChoice): void => {
    const next: Record<string, SettingsSyncConflictChoice> = {}
    for (const item of conflicts.items) {
      next[item.id] = choice
    }
    setChoices(next)
  }

  return (
    <>
      <div className="border-b border-border px-1 py-0.5">
        <SheetHeader>
          <SheetTitle>
            {t('settings.settingsSync.conflicts.title', 'Resolve sync conflicts')}
          </SheetTitle>
          <SheetDescription>
            {t(
              'settings.settingsSync.conflicts.description',
              'These settings changed on both this computer and Orca Cloud since your last sync. Choose which value to keep for each one.'
            )}
          </SheetDescription>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => setAll('local')}
            >
              {t('settings.settingsSync.conflicts.keepAllLocal', 'Keep all local')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => setAll('cloud')}
            >
              {t('settings.settingsSync.conflicts.useAllCloud', 'Use all cloud')}
            </Button>
          </div>
        </SheetHeader>
      </div>

      <div className="scrollbar-sleek flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {conflicts.items.map((item) => {
          const picked = choices[item.id] ?? 'cloud'
          const { localText, remoteText } = formatSyncConflictPair(
            item.localValue,
            item.remoteValue,
            t
          )
          return (
            <div
              key={item.id}
              className="space-y-2.5 rounded-lg border border-border bg-card p-3.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium text-foreground">{item.label}</p>
                <Badge variant="compactMuted">{getSyncCategoryLabel(item.category, t)}</Badge>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={picked === 'local'}
                  disabled={busy}
                  onClick={() => setChoices((prev) => ({ ...prev, [item.id]: 'local' }))}
                  className={`cursor-pointer rounded-md border p-2.5 text-left transition-colors ${
                    picked === 'local'
                      ? 'border-foreground bg-accent text-foreground'
                      : 'border-border bg-muted/20 text-muted-foreground hover:bg-muted/40'
                  }`}
                >
                  <p className="text-2xs font-medium">
                    {t('settings.settingsSync.keepLocal', 'This computer')}
                  </p>
                  <p className="mt-0.5 break-words font-mono text-2xs text-foreground">
                    {localText}
                  </p>
                </button>
                <button
                  type="button"
                  aria-pressed={picked === 'cloud'}
                  disabled={busy}
                  onClick={() => setChoices((prev) => ({ ...prev, [item.id]: 'cloud' }))}
                  className={`cursor-pointer rounded-md border p-2.5 text-left transition-colors ${
                    picked === 'cloud'
                      ? 'border-foreground bg-accent text-foreground'
                      : 'border-border bg-muted/20 text-muted-foreground hover:bg-muted/40'
                  }`}
                >
                  <p className="text-2xs font-medium">
                    {t('settings.settingsSync.useCloud', 'Cloud')}
                  </p>
                  <p className="mt-0.5 break-words font-mono text-2xs text-foreground">
                    {remoteText}
                  </p>
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => void onResolve(choices)}>
          {busy ? <LoadingSpinner className="size-3.5" /> : null}
          {t('settings.settingsSync.conflicts.resolveButton', 'Resolve & sync')}
        </Button>
      </div>
    </>
  )
}

export function SettingsSyncConflictsSheet({
  open,
  onOpenChange,
  conflicts,
  busy,
  onResolve
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  conflicts: SettingsSyncPendingConflicts | null
  busy: boolean
  onResolve: (resolutions: Record<string, SettingsSyncConflictChoice>) => Promise<boolean>
}): React.JSX.Element {
  return (
    <Sheet open={open && conflicts !== null} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <SheetContent side="right">
        {conflicts ? (
          <SettingsSyncConflictsSheetBody
            key={`${conflicts.remoteSyncGeneration}:${conflicts.remoteRevision}:${conflicts.detectedAt}`}
            conflicts={conflicts}
            busy={busy}
            onResolve={onResolve}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

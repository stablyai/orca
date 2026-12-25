import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../../store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'

export function forgetDismissedCodexPane(ptyId: string): void {
  // Clear the persisted launch record too, or startup recreates this answered renderer notice.
  void window.api.codexAccounts.forgetStalePanes({ ptyIds: [ptyId] }).catch((err: unknown) => {
    console.warn('Failed to forget dismissed Codex pane account:', err)
  })
}

export function CodexRestartingOverlay({
  ptyId,
  onReturnFocus
}: {
  ptyId: string
  onReturnFocus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Offer Keep old only while the queued restart is still unclaimed so input cannot reopen during replacement spawn.
  const isPending = useAppStoreEntry(
    'pendingPaneAccountRestarts',
    ptyId,
    (entry) => entry === 'codex'
  )

  const handleCancelPending = (): void => {
    const cancelled = useAppStore.getState().cancelPendingCodexRestart(ptyId)
    if (!cancelled) {
      return
    }
    onReturnFocus()
    forgetDismissedCodexPane(ptyId)
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-50 flex items-center justify-center p-3 outline-none"
    >
      <div className="pointer-events-auto flex w-full max-w-[24.5rem] items-center gap-2.5 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-xs animate-in fade-in duration-150 delay-150 fill-mode-backwards motion-reduce:animate-none">
        <LoadingSpinner className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {t('terminal.codexRestart.restarting', 'Restarting…')}
        </span>
        {isPending ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="sm"
            className="shrink-0"
            title={t('auto.components.CodexRestartChip.6133594b12', 'Keep old account')}
            onClick={handleCancelPending}
          >
            {t('terminal.codexRestart.keepOld', 'Keep old')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

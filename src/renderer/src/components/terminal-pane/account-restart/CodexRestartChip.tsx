import { useEffect, useId, useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useAppStore } from '../../../store/index'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { shouldFocusMobileDriverAction } from '../mobile-driver/mobile-driver-overlay-focus'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'
import { withdrawCodexPaneAccountRestart } from './codex-account-restart-stop'

function isInsideHiddenTree(element: HTMLElement): boolean {
  return element.closest('[aria-hidden="true"], [hidden], [inert]') !== null
}

type RestartNotice = {
  previousAccountLabel: string
  nextAccountLabel: string
  restartBlockedBy?: 'manual'
}

export default function CodexRestartChip({
  isVisible = true,
  ptyId,
  onReturnFocus,
  shouldFocus = false
}: {
  isVisible?: boolean
  ptyId: string
  onReturnFocus: () => void
  shouldFocus?: boolean
}): React.JSX.Element | null {
  // Select by PTY in O(1) so split panes ignore unrelated map churn without per-pane workspace scans.
  const restartNotice = useAppStore((state) => state.codexRestartNoticeByPtyId[ptyId])
  if (!restartNotice || !awaitsCodexRestartAnswer(restartNotice)) {
    return null
  }

  const handleRestart = (): void => {
    useAppStore.getState().queuePaneAccountRestarts([ptyId], 'codex')
    onReturnFocus()
  }

  const handleDismiss = (): void => {
    useAppStore.getState().dismissCodexRestartNotices([ptyId])
    withdrawCodexPaneAccountRestart(ptyId)
    onReturnFocus()
    // Clear the persisted launch record too, or startup recreates this answered renderer notice.
    void window.api.codexAccounts.forgetStalePanes({ ptyIds: [ptyId] }).catch((err: unknown) => {
      console.warn('Failed to forget dismissed Codex pane account:', err)
    })
  }

  return (
    <LoudRestartOverlay
      isVisible={isVisible}
      ptyId={ptyId}
      restartNotice={restartNotice}
      shouldFocus={shouldFocus}
      onDismiss={handleDismiss}
      onRestart={handleRestart}
    />
  )
}

function LoudRestartOverlay({
  isVisible,
  ptyId,
  restartNotice,
  shouldFocus,
  onDismiss,
  onRestart
}: {
  isVisible: boolean
  ptyId: string
  restartNotice: RestartNotice
  shouldFocus: boolean
  onDismiss: () => void
  onRestart: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const bodyId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const manual = restartNotice.restartBlockedBy === 'manual'

  // Focus only if the user is not typing elsewhere. Focus the dialog, never Restart, so Space/Enter cannot destroy an unchosen session (#10863).
  useEffect(() => {
    if (!isVisible || !shouldFocus) {
      return
    }
    const root = rootRef.current
    if (!root || isInsideHiddenTree(root)) {
      return
    }
    const paneScope = root.parentElement
    if (shouldFocusMobileDriverAction(document.activeElement, document.body, paneScope)) {
      root.focus()
    }
  }, [
    isVisible,
    ptyId,
    restartNotice.previousAccountLabel,
    restartNotice.nextAccountLabel,
    shouldFocus
  ])

  return (
    <div
      ref={rootRef}
      role="dialog"
      data-overlay-focus-scope="parent"
      // Allow programmatic focus while keeping Tab navigation on Restart/Keep.
      tabIndex={-1}
      aria-live="assertive"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onMouseDown={(event) => {
        if (event.button === 0 && event.target === event.currentTarget) {
          onDismiss()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onDismiss()
        }
      }}
      className="@container absolute inset-0 z-50 flex items-center justify-center px-3 py-6 outline-none"
    >
      <div className="pointer-events-auto flex w-full max-w-[30rem] flex-col gap-3 rounded-lg border border-border bg-card p-6 pb-5 text-card-foreground shadow-xs @max-[360px]:px-3">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-muted">
            <RefreshCw className="size-5 text-foreground" aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="text-xs font-medium uppercase tracking-wide text-foreground">
              {t('auto.components.CodexRestartChip.d3e8a1f4b2', 'Account switched')}
            </div>
            <div id={titleId} className="text-base font-semibold leading-tight">
              <Trans
                i18n={i18n}
                defaults={t(
                  'auto.components.CodexRestartChip.a4c8e1b2f7',
                  'Codex is still signed in as {{value0}}',
                  { value0: '<account/>' }
                )}
                components={{
                  account: (
                    <span
                      className="inline-block max-w-full truncate align-bottom"
                      title={restartNotice.previousAccountLabel}
                    >
                      {restartNotice.previousAccountLabel}
                    </span>
                  )
                }}
              />
            </div>
          </div>
        </div>
        <div id={bodyId} className="text-sm leading-relaxed text-muted-foreground">
          {manual
            ? // This pane's shell still carries the old account's CODEX_HOME, and after an unknown
              // stop there may be no Codex left to exit: only a new pane is on the new account.
              t(
                'auto.components.CodexRestartChip.5b8e1d2f40',
                'Close this pane and start Codex in a new one.'
              )
            : t('auto.components.CodexRestartChip.9375620cc3', 'Restart to use {{value0}}.', {
                value0: restartNotice.nextAccountLabel
              })}
        </div>
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          {manual ? (
            // Restart would only be refused again on a route Orca cannot stop safely.
            <Button type="button" variant="default" size="sm" onClick={onDismiss}>
              {t('auto.components.CodexRestartChip.7f2e9b4c10', 'Dismiss')}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" size="sm" onClick={onDismiss}>
                {t('auto.components.CodexRestartChip.6133594b12', 'Keep old account')}
              </Button>
              <Button type="button" variant="default" size="sm" onClick={onRestart}>
                <RefreshCw />
                {t('auto.components.CodexRestartChip.c72a5fb234', 'Restart')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

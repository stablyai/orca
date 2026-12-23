import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { RuntimeTerminalDriverState } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { mayTakeWorkspaceFocus } from '@/lib/workspace/grid-view/workspace-grid-view-actions'
import {
  isInsideHiddenTree,
  shouldFocusMobileDriverAction
} from '../../../terminal-pane/mobile-driver/mobile-driver-overlay-focus'

type Props = {
  driver: RuntimeTerminalDriverState
  worktreeId: string
  onTakeBack: () => void | Promise<void>
  onTakeBackAll: () => void | Promise<void>
}

const OVERLAY_TITLE_ID = 'browser-mobile-driver-overlay-title'

export function BrowserMobileDriverOverlay({
  driver,
  worktreeId,
  onTakeBack,
  onTakeBackAll
}: Props): ReactElement | null {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const [takeBackFailed, setTakeBackFailed] = useState(false)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const takeBackButtonRef = useRef<HTMLButtonElement | null>(null)
  const isMobileDriving = driver.kind === 'mobile'

  const setOverlayRef = useCallback((node: HTMLDivElement | null): void => {
    overlayRef.current = node
    if (node) {
      // Reset when the overlay returns; a late prior reclaim must not leave the next session disabled.
      setPending(false)
      setTakeBackFailed(false)
    }
  }, [])

  // Only a visible, focused split takes focus, and only from this page's paused input or no owner.
  useEffect(() => {
    const root = overlayRef.current
    if (
      !isMobileDriving ||
      !root ||
      isInsideHiddenTree(root) ||
      root.closest('[data-unfocused-split-group]') ||
      // Another grid view cell is in use; an unfocused cell is visible but must not take focus.
      !mayTakeWorkspaceFocus(worktreeId)
    ) {
      return
    }
    // The slot also holds this tab's webviews, which sit outside the overlay's wrapper.
    const paneScope = root.closest('[data-browser-overlay-tab-id]') ?? root.parentElement
    if (shouldFocusMobileDriverAction(document.activeElement, document.body, paneScope)) {
      takeBackButtonRef.current?.focus()
    }
  }, [isMobileDriving, worktreeId])

  if (!isMobileDriving) {
    return null
  }

  const runTakeBack = async (takeBack: () => void | Promise<void>): Promise<void> => {
    if (pending) {
      return
    }
    setPending(true)
    setTakeBackFailed(false)
    await runWithFinally(
      async () => {
        try {
          await takeBack()
        } catch {
          // Show reclaim failure and permit retry when the runtime is gone or the phone still holds the lock.
          if (overlayRef.current !== null) {
            setTakeBackFailed(true)
          }
        }
      },
      () => {
        if (overlayRef.current !== null) {
          setPending(false)
        }
      }
    )
  }

  return (
    <div
      ref={setOverlayRef}
      role="dialog"
      data-overlay-focus-scope="parent"
      aria-modal="true"
      aria-labelledby={OVERLAY_TITLE_ID}
      aria-live="assertive"
      className={cn(
        'pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-background/80 p-6',
        'mobile-browser-driver-banner'
      )}
    >
      <div className="pointer-events-auto flex w-full max-w-[30rem] flex-col gap-3 rounded-lg border border-border bg-card p-6 pb-5 text-card-foreground shadow-xs">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span aria-hidden="true">●</span>
          <span>
            {t(
              'auto.components.browser.pane.BrowserMobileDriverOverlay.20539eca03',
              'Mobile is driving this browser'
            )}
          </span>
        </div>
        <div id={OVERLAY_TITLE_ID} className="text-base font-semibold leading-tight">
          {t(
            'auto.components.browser.pane.BrowserMobileDriverOverlay.d9768ec642',
            'Browser input is paused'
          )}
        </div>
        <div className="text-sm leading-relaxed text-muted-foreground">
          {t(
            'auto.components.browser.pane.BrowserMobileDriverOverlay.f4ecd61552',
            'This tab is being controlled from your phone. Take back to use it on desktop.'
          )}
        </div>
        {takeBackFailed ? (
          <div role="alert" className="text-sm leading-relaxed text-destructive">
            {t(
              'auto.components.browser.pane.BrowserMobileDriverOverlay.7c31b0da94',
              "Couldn't take back this tab. Check the phone session, then try again."
            )}
          </div>
        ) : null}
        <div className="mt-1 flex justify-end gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => runTakeBack(onTakeBackAll)}
            disabled={pending}
          >
            {t('auto.components.terminal.pane.MobileDriverOverlay.2f7b4d1e95', 'Take back all')}
          </Button>
          <Button
            ref={takeBackButtonRef}
            type="button"
            size="sm"
            onClick={() => runTakeBack(onTakeBack)}
            disabled={pending}
          >
            {t('auto.components.browser.pane.BrowserMobileDriverOverlay.a6914ee43f', 'Take back')}
          </Button>
        </div>
      </div>
    </div>
  )
}

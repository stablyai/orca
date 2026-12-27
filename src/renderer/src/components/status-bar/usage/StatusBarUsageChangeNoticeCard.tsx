import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BarChart3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

const SHOW_DELAY_MS = 1_800
const ANCHOR_GAP_PX = 10
const CARD_WIDTH_PX = 320

type AnchorPosition = { bottom: number; left: number }

function measureAnchorPosition(anchor: HTMLElement): AnchorPosition | null {
  const rect = anchor.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    return null
  }
  const maxLeft = Math.max(8, window.innerWidth - CARD_WIDTH_PX - 16)
  return {
    // Anchor fixed positioning above the meters through viewport resizing.
    bottom: Math.max(8, window.innerHeight - rect.top + ANCHOR_GAP_PX),
    left: Math.min(Math.max(8, rect.left), maxLeft)
  }
}

/** Portals above the usage meters without taking focus or obscuring their menus. */
export function StatusBarUsageChangeNoticeCard({
  children,
  noticeKey,
  eligible,
  dismiss,
  title,
  description,
  action
}: {
  children: ReactNode
  noticeKey: string
  eligible: boolean
  dismiss: () => void
  title: string
  description: ReactNode
  action?: { label: string; onClick: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const rightAligned = useAppStoreKey(
    'settings',
    (settings) => settings?.rightAlignUsageMeters === true
  )
  const [elapsedNoticeKey, setElapsedNoticeKey] = useState<string | null>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const [anchorPosition, setAnchorPosition] = useState<AnchorPosition | null>(null)

  useEffect(() => {
    setElapsedNoticeKey(null)
    if (!eligible) {
      return
    }
    const timer = window.setTimeout(() => {
      setElapsedNoticeKey(noticeKey)
    }, SHOW_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [eligible, noticeKey])

  const open = eligible && elapsedNoticeKey === noticeKey

  // Alignment can move the anchor without changing its measured size.
  useLayoutEffect(() => {
    if (!open) {
      setAnchorPosition(null)
      return
    }
    const anchor = anchorRef.current
    if (!anchor) {
      return
    }

    const update = (): void => {
      const next = measureAnchorPosition(anchor)
      // Reuse equal geometry to prevent ResizeObserver deliveries from feeding a layout-effect render loop.
      setAnchorPosition((prev) =>
        prev === next || (prev && next && prev.bottom === next.bottom && prev.left === next.left)
          ? prev
          : next
      )
    }
    update()

    // Usage changes can move meters without resizing the window; track the anchor itself.
    const observer = new ResizeObserver(update)
    observer.observe(anchor)
    // The refresh control and neighboring chips change these widths independently.
    for (const selector of ['[data-usage-row]', '[data-usage-area]']) {
      const container = anchor.closest(selector)
      if (container) {
        observer.observe(container)
      }
    }
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [open, rightAligned])

  const shown = open && anchorPosition !== null

  useEffect(() => {
    if (!shown) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Why: an Escape already consumed by a menu, dialog or the chat composer must not dismiss this for good.
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeOwnedKeyboardEvent(event)) {
        event.preventDefault()
        dismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [dismiss, shown])

  const card =
    open && anchorPosition
      ? createPortal(
          <div
            role="status"
            aria-label={title}
            // Stay below provider menus so they remain clickable.
            className="status-bar-change-notice-card fixed z-[50] w-[320px] max-w-[calc(100vw-24px)] rounded-lg p-3.5"
            style={{
              bottom: anchorPosition.bottom,
              left: anchorPosition.left
            }}
          >
            <NoticeCloseButton
              label={t(
                'auto.components.status.bar.UsagePercentageDisplayChangeNotice.dismiss',
                'Dismiss'
              )}
              onClick={dismiss}
            />
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center gap-2">
                <span
                  className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-foreground"
                  aria-hidden="true"
                >
                  <BarChart3 className="size-3.5" />
                </span>
                <div className="text-sm font-semibold leading-snug">{title}</div>
              </div>
              <p className="text-sm leading-5 text-muted-foreground">{description}</p>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              {action ? (
                <Button
                  variant="default"
                  size="sm"
                  className="min-w-0 flex-1"
                  onClick={action.onClick}
                >
                  {action.label}
                </Button>
              ) : null}
              <Button variant={action ? 'secondary' : 'default'} size="sm" onClick={dismiss}>
                {t('auto.components.status.bar.UsagePercentageDisplayChangeNotice.gotIt', 'Got it')}
              </Button>
            </div>
          </div>,
          document.body
        )
      : null

  return (
    <>
      <div ref={anchorRef} className="flex items-center gap-3">
        {children}
      </div>
      {card}
    </>
  )
}

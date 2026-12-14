import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'

const NAV_TIP_DISMISSED_KEY = 'orca.bots.quick-reply-nav-tip-dismissed'
const navTipListeners = new Set<() => void>()
let navTipDismissed = false
let navTipStorageFailed = false

// font-sans: preflight sets <kbd> to monospace. The stronger bottom edge gives the cap its depth.
const TIP_CAP =
  'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-background/15 border-b-background/30 bg-background/10 px-1 font-sans text-2xs font-medium leading-none'

function readNavTipDismissed(): boolean {
  if (navTipStorageFailed && navTipDismissed) {
    return true
  }
  try {
    navTipDismissed = window.localStorage.getItem(NAV_TIP_DISMISSED_KEY) === '1'
  } catch {
    // Fail closed when storage is unavailable so the one-time tip never nags.
    navTipDismissed = true
  }
  return navTipDismissed
}

export function dismissQuickReplyNavTip(): void {
  if (navTipDismissed) {
    return
  }
  navTipDismissed = true
  try {
    window.localStorage.setItem(NAV_TIP_DISMISSED_KEY, '1')
  } catch {
    navTipStorageFailed = true
  }
  for (const listener of navTipListeners) {
    listener()
  }
}

export function BotItemQuickReplyNavTip({
  visible
}: {
  visible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [dismissed, setDismissed] = useState(readNavTipDismissed)

  useEffect(() => {
    if (dismissed) {
      return
    }
    const onDismiss = (): void => setDismissed(true)
    navTipListeners.add(onDismiss)
    return () => {
      navTipListeners.delete(onDismiss)
    }
  }, [dismissed])

  if (!visible || dismissed) {
    return null
  }

  const modKey = getScreenSubmitModifierLabel()

  return (
    <div
      role="status"
      data-quick-reply-nav-tip=""
      className="relative mt-2.5 inline-flex w-fit max-w-full items-center gap-3 rounded-lg border border-background/10 bg-foreground py-1.5 pl-2 pr-1.5 text-background shadow-floating"
    >
      {/* Over the 1–n key column: block padding 8 + row padding 8 + half an 18px cap − half the caret. */}
      <span
        aria-hidden
        className="absolute -top-[5.5px] left-5 size-2.5 rotate-45 rounded-tl-[2px] border-l border-t border-background/10 bg-foreground"
      />
      <span className="flex min-w-0 items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1">
          <kbd className={TIP_CAP}>{modKey}</kbd>
          <span aria-hidden="true" className="text-2xs text-background/50">
            +
          </span>
          <kbd className={TIP_CAP}>↑</kbd>
          <kbd className={TIP_CAP}>↓</kbd>
        </span>
        <span className="whitespace-nowrap text-xs font-medium">
          {t('bots.items.ask.navigateTip', 'Navigate')}
        </span>
      </span>
      <button
        type="button"
        className="h-6 shrink-0 whitespace-nowrap rounded-md bg-background px-2.5 text-xs font-medium text-foreground outline-none transition-colors hover:bg-background/90 focus-visible:ring-2 focus-visible:ring-background/50"
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[data-bot-item-pane]')?.focus({
            preventScroll: true
          })
          dismissQuickReplyNavTip()
        }}
      >
        {t('bots.items.ask.gotIt', 'Got it')}
      </button>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'

const NAV_TIP_DISMISSED_KEY = 'orca.bots.quick-reply-nav-tip-dismissed'
const navTipListeners = new Set<() => void>()
let navTipDismissed = false
let navTipStorageFailed = false

const TIP_CAP =
  'inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-[4.5px] border border-current/20 bg-current/15 px-1 text-2xs font-medium leading-none'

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
  isMac,
  visible
}: {
  isMac: boolean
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
      className="relative mt-2.5 inline-flex w-fit max-w-full items-center gap-3 rounded-[10px] border border-primary/15 bg-primary py-1.5 pl-2.5 pr-2 text-primary-foreground shadow-[0_10px_24px_-6px_rgb(0_0_0/0.26),0_2px_6px_-1px_rgb(0_0_0/0.12)]"
    >
      <span
        aria-hidden
        className="absolute -top-[4.5px] left-5 size-[9px] rotate-45 rounded-tl-[1.5px] bg-primary"
      />
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex shrink-0 items-center gap-[3px]">
          <kbd className={TIP_CAP}>{modKey}</kbd>
          {!isMac ? <span className="text-[10px] opacity-75">+</span> : null}
          <kbd className={TIP_CAP}>↑</kbd>
          <kbd className={TIP_CAP}>↓</kbd>
        </span>
        <span className="whitespace-nowrap text-xs font-medium tracking-[-0.005em]">
          {t('bots.items.ask.navigateTip', 'Navigate')}
        </span>
      </span>
      <button
        type="button"
        className="shrink-0 whitespace-nowrap rounded-md border border-current/20 bg-current/15 px-2.5 py-[3px] text-2xs font-semibold leading-4 outline-none transition-colors hover:bg-current/25 focus-visible:ring-2 focus-visible:ring-ring/50"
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

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'

const NAV_TIP_DISMISSED_KEY = 'orca.bots.quick-reply-nav-tip-dismissed'
const navTipListeners = new Set<() => void>()
let navTipDismissed = false
let navTipStorageFailed = false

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

  return (
    <div
      role="status"
      data-quick-reply-nav-tip=""
      className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-2xs text-muted-foreground"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1 [overflow-wrap:anywhere]">
        <ShortcutKeyCombo keys={[getScreenSubmitModifierLabel(), '↑/↓']} size="compact" />
        {t('bots.items.ask.navigateTip', 'Navigate')}
      </span>
      <Button
        type="button"
        variant="link-muted"
        size="inlineInherit"
        className="ml-auto min-h-5"
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[data-bot-item-pane]')?.focus({
            preventScroll: true
          })
          dismissQuickReplyNavTip()
        }}
      >
        {t('bots.items.ask.gotIt', 'Got it')}
      </Button>
    </div>
  )
}

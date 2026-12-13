import { STRIP_TINTED_TOOLBAR_CLASS } from '@/components/tab-group/panel/tab-group-frame'
import { ArrowLeft, ArrowRight, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE,
  BROWSER_CHROME_ADDRESS_SLOT_HEIGHT_CLASS
} from '../address-bar/browser-chrome-address-slot'

/** Local/client-hosted panes provide webview controls; legacy streamed panes provide runtime RPCs. */
export type BrowserNavigationControls = {
  canGoBack: boolean
  canGoForward: boolean
  goBack: () => void
  goForward: () => void
  reload: () => void
  navigate: (url: string) => void
}

/** Share history/tool layout while the identity slot varies between editable URLs and read-only document paths. */
export function BrowserNavigationControlRow({
  controls,
  addressSlot,
  reloadControl,
  reloadLabel,
  reloadShowsStop = false,
  hideBack = false,
  hideForward = false,
  hideReload = false,
  showTourAnchors = true,
  rowRef,
  children
}: {
  controls: BrowserNavigationControls
  /** The surface's identity widget: an editable address bar, or a read-only document chip. */
  addressSlot: React.ReactNode
  reloadControl?: React.ReactNode
  /** Accessible name for the default reload button, which doubles as Stop and Retry. */
  reloadLabel?: string
  /** Only when the default button's click stops the load, matching its Stop label. */
  reloadShowsStop?: boolean
  /** Folded into the overflow menu when the toolbar narrows. */
  hideBack?: boolean
  hideForward?: boolean
  hideReload?: boolean
  /** Off for surfaces the browsing tour does not cover — a second anchor would steal its steps. */
  showTourAnchors?: boolean
  rowRef?: React.Ref<HTMLDivElement>
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const hasLeadingNav = !hideBack || !hideForward || !hideReload
  return (
    <div
      ref={rowRef}
      className={`relative z-10 flex shrink-0 items-center gap-1 px-2 py-1 ${STRIP_TINTED_TOOLBAR_CLASS}`}
      {...(showTourAnchors ? { 'data-contextual-tour-target': 'browser-toolbar' } : {})}
      // Why: the toolbar belongs to its page, so side buttons step that page's history like a press
      // inside it, and preventDefault keeps the window listener from stepping workspace history.
      onMouseUp={(event) => {
        if (event.button !== 3 && event.button !== 4) {
          return
        }
        event.preventDefault()
        if (event.button === 3) {
          if (controls.canGoBack) {
            controls.goBack()
          }
        } else if (controls.canGoForward) {
          controls.goForward()
        }
      }}
    >
      {!hideBack ? (
        <Button
          size="icon-xs"
          variant="muted-field-icon"
          onClick={controls.goBack}
          disabled={!controls.canGoBack}
          aria-label={t('browser.navigation.back', 'Back')}
        >
          <ArrowLeft className="size-3.5" />
        </Button>
      ) : null}
      {!hideForward ? (
        <Button
          size="icon-xs"
          variant="muted-field-icon"
          onClick={controls.goForward}
          disabled={!controls.canGoForward}
          aria-label={t('browser.navigation.forward', 'Forward')}
        >
          <ArrowRight className="size-3.5" />
        </Button>
      ) : null}
      {!hideReload
        ? (reloadControl ?? (
            <Button
              size="icon-xs"
              variant="muted-field-icon"
              onClick={controls.reload}
              aria-label={reloadLabel ?? t('browser.navigation.reload', 'Reload')}
            >
              {reloadShowsStop ? <X className="size-3.5" /> : <RefreshCw className="size-3.5" />}
            </Button>
          ))
        : null}

      <div
        className={cn(
          hasLeadingNav ? 'mx-1' : 'mr-1',
          'flex min-w-0 flex-1 items-stretch',
          BROWSER_CHROME_ADDRESS_SLOT_HEIGHT_CLASS
        )}
        {...{ [BROWSER_CHROME_ADDRESS_SLOT_ATTRIBUTE]: 'true' }}
      >
        {addressSlot}
      </div>

      {children}
    </div>
  )
}

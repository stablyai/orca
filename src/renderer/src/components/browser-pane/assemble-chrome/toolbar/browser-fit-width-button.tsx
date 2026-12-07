import { MoveHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { publishBrowserPageSiteDisplay } from '../../host-guest/viewport/browser-page-zoom'
import { useBrowserPageSiteDisplay } from './use-browser-page-site-display'
import type { BrowserPageSiteDisplaySource } from './browser-page-site-display-source'

/** Address-field toggle for the site's fit-width; hidden where the host cannot fit pages. */
export function BrowserFitWidthButton({
  browserPageId,
  siteDisplaySource,
  url,
  isActive
}: {
  browserPageId: string
  siteDisplaySource: BrowserPageSiteDisplaySource | null
  url: string
  isActive: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const display = useBrowserPageSiteDisplay(browserPageId, siteDisplaySource, url, isActive)
  const setFitWidth = siteDisplaySource?.setFitWidth
  if (!setFitWidth || !display?.site) {
    return null
  }
  const active = display.fitWidth === true
  const label = t('auto.components.browser.pane.BrowserToolbarMenu.fitWidth', 'Fit to Width')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant={active ? 'default' : 'muted-field-icon'}
          aria-label={label}
          aria-pressed={active}
          onClick={() =>
            void setFitWidth(!active)
              .then((next) => publishBrowserPageSiteDisplay({ browserPageId, display: next }))
              .catch(() => undefined)
          }
        >
          <MoveHorizontal className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

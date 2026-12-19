import { Check, Minus, MoveHorizontal, Plus, RotateCcw, SunMoon, ZoomIn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  browserPageZoomLevelToPercent,
  nextBrowserPageZoomLevel,
  type BrowserPageZoomDirection
} from '../../../../../../shared/browser/site-settings/browser-page-zoom'
import {
  isBrowserSiteColorScheme,
  type BrowserPageSiteDisplay,
  type BrowserSiteColorScheme
} from '../../../../../../shared/browser/site-settings/browser-site-display'

const ZOOM_KEY_DIRECTIONS: Record<string, BrowserPageZoomDirection> = {
  '-': 'out',
  '=': 'in',
  '+': 'in',
  '0': 'reset'
}

export function BrowserToolbarZoomRow({
  display,
  onZoom
}: {
  display: BrowserPageSiteDisplay | null
  onZoom: (direction: BrowserPageZoomDirection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const zoomLevel = display?.zoomLevel ?? 0
  const percent = browserPageZoomLevelToPercent(zoomLevel)
  return (
    <DropdownMenuItem
      disabled={!display?.site}
      aria-label={t(
        'auto.components.browser.pane.BrowserToolbarMenu.zoomPercent',
        'Zoom {{value0}}%',
        { value0: percent }
      )}
      // Why: keep the menu open so zoom can be stepped more than once.
      onSelect={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const direction = ZOOM_KEY_DIRECTIONS[event.key]
        if (direction) {
          event.preventDefault()
          onZoom(direction)
        }
      }}
    >
      <ZoomIn className="size-3.5" />
      {t('auto.components.browser.pane.BrowserToolbarMenu.zoom', 'Zoom')}
      <span className="ml-auto flex items-center">
        <Button
          variant="ghost"
          size="icon-xs"
          tabIndex={-1}
          disabled={nextBrowserPageZoomLevel(zoomLevel, 'out') === zoomLevel}
          aria-label={t('auto.components.browser.pane.BrowserToolbarMenu.zoomOut', 'Zoom out')}
          onClick={() => onZoom('out')}
        >
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          tabIndex={-1}
          aria-label={t('auto.components.browser.pane.BrowserToolbarMenu.resetZoom', 'Reset zoom')}
          onClick={() => onZoom('reset')}
        >
          <span className="min-w-8 tabular-nums">{percent}%</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          tabIndex={-1}
          disabled={nextBrowserPageZoomLevel(zoomLevel, 'in') === zoomLevel}
          aria-label={t('auto.components.browser.pane.BrowserToolbarMenu.zoomIn', 'Zoom in')}
          onClick={() => onZoom('in')}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          tabIndex={-1}
          disabled={!display?.siteHasZoom}
          aria-label={t('auto.components.browser.pane.BrowserToolbarMenu.resetZoom', 'Reset zoom')}
          onClick={() => onZoom('reset')}
        >
          <RotateCcw />
        </Button>
      </span>
    </DropdownMenuItem>
  )
}

export function BrowserToolbarFitWidthItem({
  display,
  onSetFitWidth
}: {
  display: BrowserPageSiteDisplay | null
  onSetFitWidth: (fitWidth: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const checked = display?.fitWidth === true
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={!display?.site}
      onSelect={() => onSetFitWidth(!checked)}
    >
      <MoveHorizontal className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">
        {t('auto.components.browser.pane.BrowserToolbarMenu.fitWidth', 'Fit to Width')}
      </span>
      {checked ? <Check className="size-3.5 text-muted-foreground" aria-hidden /> : null}
    </DropdownMenuItem>
  )
}

const MATCH_ORCA_VALUE = 'orca'

export function BrowserToolbarAppearanceSub({
  browserPageId,
  display,
  onSetColorScheme
}: {
  browserPageId: string
  display: BrowserPageSiteDisplay | null
  onSetColorScheme: (colorScheme: BrowserSiteColorScheme | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={!display?.site}>
        <SunMoon className="size-3.5" />
        {t('auto.components.browser.pane.BrowserToolbarMenu.appearance', 'Appearance')}
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent data-browser-page-menu-id={browserPageId}>
          <DropdownMenuRadioGroup
            value={display?.colorScheme ?? MATCH_ORCA_VALUE}
            onValueChange={(value) =>
              onSetColorScheme(isBrowserSiteColorScheme(value) ? value : null)
            }
          >
            <DropdownMenuRadioItem value={MATCH_ORCA_VALUE}>
              {t(
                'auto.components.browser.pane.BrowserToolbarMenu.appearanceMatchOrca',
                'Match Quibo'
              )}
            </DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            <DropdownMenuRadioItem value="light">
              {t('auto.components.browser.pane.BrowserToolbarMenu.appearanceLight', 'Light')}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">
              {t('auto.components.browser.pane.BrowserToolbarMenu.appearanceDark', 'Dark')}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}

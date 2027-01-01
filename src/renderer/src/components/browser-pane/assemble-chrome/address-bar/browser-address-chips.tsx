import { ExternalLink, FileCode2, Monitor, MoveHorizontal, ZoomIn } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { browserPageZoomLevelToPercent } from '#shared/browser/site-settings/browser-page-zoom'
import { browserSiteDisplayKey } from '#shared/browser/site-settings/browser-site-display'
import type { BrowserViewportPresetId } from '#shared/browser/workspaces/browser-workspace-types'
import { getBrowserViewportPreset } from '#shared/browser/guest-lifecycle/browser-viewport-presets'
import { publishBrowserPageSiteDisplay } from '../../host-guest/viewport/browser-page-zoom'
import { useBrowserPageAgentViewport } from '@/lib/browser/guest/browser-page-agent-viewport'
import { useBrowserPageSiteDisplay } from '../toolbar/use-browser-page-site-display'
import type { BrowserPageSiteDisplaySource } from '../toolbar/browser-page-site-display-source'

function AddressChip({
  label,
  tooltip,
  onClick,
  children
}: {
  label: string
  tooltip: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={`${tooltip} (${label})`}
          onClick={onClick}
        >
          {children}
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** Zoom, fit-width and viewport show only when they differ from the default; a click puts them back. */
export function BrowserPageStateChips({
  browserPageId,
  siteDisplaySource,
  url,
  viewportPresetId,
  onApplyViewportPreset,
  isActive
}: {
  browserPageId: string
  /** Null where the page's host can't report its site zoom. */
  siteDisplaySource: BrowserPageSiteDisplaySource | null
  url: string
  viewportPresetId: BrowserViewportPresetId | null
  onApplyViewportPreset: (nextId: BrowserViewportPresetId | null) => void
  isActive: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const read = useBrowserPageSiteDisplay(browserPageId, siteDisplaySource, url, isActive)
  // Why: until the re-read lands after navigation, the last display belongs to the previous site.
  const display = read?.site && read.site === browserSiteDisplayKey(url) ? read : null
  const agentViewport = useBrowserPageAgentViewport(browserPageId)
  const viewport = agentViewport ?? getBrowserViewportPreset(viewportPresetId)
  const showZoom = Boolean(display?.siteHasZoom)
  const setFitWidth = display?.fitWidth ? siteDisplaySource?.setFitWidth : undefined
  if (!showZoom && !setFitWidth && !viewport) {
    return null
  }
  return (
    <>
      {showZoom && display && siteDisplaySource ? (
        <AddressChip
          label={`${browserPageZoomLevelToPercent(display.zoomLevel)}%`}
          tooltip={t('browser.toolbar.resetZoom', 'Reset zoom')}
          onClick={() =>
            void siteDisplaySource
              .zoom('reset')
              .then((next) => publishBrowserPageSiteDisplay({ browserPageId, display: next }))
              .catch(() => undefined)
          }
        >
          <ZoomIn className="size-3.5" />
        </AddressChip>
      ) : null}
      {setFitWidth ? (
        <AddressChip
          label={t('auto.components.browser.pane.BrowserToolbarMenu.fitWidth', 'Fit to Width')}
          tooltip={t('browser.toolbar.stopFitWidth', 'Stop fitting to width')}
          onClick={() =>
            void setFitWidth(false)
              .then((next) => publishBrowserPageSiteDisplay({ browserPageId, display: next }))
              .catch(() => undefined)
          }
        >
          <MoveHorizontal className="size-3.5" />
        </AddressChip>
      ) : null}
      {viewport ? (
        <AddressChip
          label={`${viewport.width} × ${viewport.height}`}
          tooltip={t('browser.toolbar.resetViewport', 'Reset viewport size')}
          onClick={() => onApplyViewportPreset(agentViewport ? viewportPresetId : null)}
        >
          <Monitor className="size-3.5" />
        </AddressChip>
      ) : null}
    </>
  )
}

export function BrowserOpenExternalButton({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.browser.pane.BrowserPane.0f41bf80c7', 'Open in default browser')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="muted-field-icon"
          aria-label={label}
          onClick={onOpen}
        >
          <ExternalLink className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function BrowserOpenSourceFileButton({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.editor.HtmlDocPreview.openSourceControl', 'Open source file')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="muted-field-icon"
          aria-label={label}
          onClick={onOpen}
        >
          <FileCode2 className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

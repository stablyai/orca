import { useRef } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  BrowserNavigationControlRow,
  type BrowserNavigationControls
} from './browser-navigation-control-row'
import {
  buildBrowserChromeFoldStages,
  useBrowserChromeToolFold
} from './use-browser-chrome-tool-fold'
import {
  BrowserAnnotateToolButton,
  BrowserAnnotateToolMenuItems,
  type BrowserChromeElementTools,
  type BrowserChromeMarkupTool,
  type BrowserChromeNoteActions
} from './browser-annotate-tool-button'
import { MarkupDrawButton } from '../../annotate/markup-tools/MarkupDrawButton'

export type BrowserChromeOverflowMenuProps = {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  /** Run after menu close without focus return; focusing the ⋯ trigger would immediately dismiss a new popover or dialog. */
  deferUntilClose: (action: () => void) => void
  onMenuCloseAutoFocus: (event: Event) => void
  /** Back, Forward, and Reload rows shown only while folded out of a narrow toolbar. */
  navigationItems: React.ReactNode
  /** Grab and Draw (plus Annotate and notes when folded out of the toolbar). */
  annotateToolItems: React.ReactNode
}

/**
 * One row for browsing and document previews: navigation, the address, one agent tool and ⋯.
 * Page actions live in the address slot; browser actions live in each surface's ⋯ menu.
 */
export function BrowserChromeToolbar({
  controls,
  leading,
  addressSlot,
  reloadControl,
  reloadLabel,
  reloadShowsStop = false,
  includeReloadInOverflow = true,
  extensionActions,
  elementTools,
  markup,
  notes,
  shareControl,
  openExternal,
  overflowMenu,
  showsAnnotate = true,
  showTourAnchors = false
}: {
  controls: BrowserNavigationControls
  leading?: React.ReactNode
  addressSlot: React.ReactNode
  reloadControl?: React.ReactNode
  reloadLabel?: string
  reloadShowsStop?: boolean
  /** False for menus that already list Reload unconditionally (e.g., document previews). */
  includeReloadInOverflow?: boolean
  /** Pinned extension buttons; null where the page's session runs no extensions. `compact` hides them, and unpinned popups anchor to ⋯. */
  extensionActions?:
    | ((
        compact: boolean,
        menuTriggerRef: React.RefObject<HTMLButtonElement | null>
      ) => React.ReactNode)
    | null
  /** Null where the page can't run the element picker; the row then offers Draw alone. */
  elementTools: BrowserChromeElementTools | null
  markup: BrowserChromeMarkupTool
  /** False where no agent shares the page, so there is nobody to send a mark to. */
  showsAnnotate?: boolean
  notes?: BrowserChromeNoteActions | null
  /** Share beside a document chip, which can't hold a nested button the way the address field does. */
  shareControl?: React.ReactNode
  /** Inline "Open in default browser" action; omitted on surfaces that don't expose it (e.g., document previews). */
  openExternal?: { onOpen: (() => void) | null } | null
  overflowMenu: (props: BrowserChromeOverflowMenuProps) => React.ReactNode
  /** Only the browsing pane anchors the contextual tour; a second anchor would steal its steps. */
  showTourAnchors?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const rowRef = useRef<HTMLDivElement>(null)
  const overflowTriggerRef = useRef<HTMLButtonElement>(null)
  const folded = useBrowserChromeToolFold(
    rowRef,
    buildBrowserChromeFoldStages({
      hasExtensions: extensionActions != null,
      hasOpenExternal: openExternal != null
    })
  )
  const backFolded = folded.has('back')
  const forwardFolded = folded.has('forward')
  const reloadFolded = folded.has('reload')
  const annotateFolded = folded.has('annotate')
  const openExternalFolded = folded.has('openExternal')
  const openExternalLabel = t(
    'auto.components.browser.pane.BrowserPane.0f41bf80c7',
    'Open in default browser'
  )
  const showFoldedReload = reloadFolded && includeReloadInOverflow
  const hasFoldedNavigation = backFolded || forwardFolded || showFoldedReload

  const afterMenuCloseRef = useRef<(() => void) | null>(null)
  const deferUntilClose = (action: () => void): void => {
    afterMenuCloseRef.current = action
  }
  const onMenuCloseAutoFocus = (event: Event): void => {
    const action = afterMenuCloseRef.current
    if (!action) {
      return
    }
    afterMenuCloseRef.current = null
    event.preventDefault()
    action()
  }

  const navigationItems = hasFoldedNavigation ? (
    <>
      {backFolded ? (
        <DropdownMenuItem disabled={!controls.canGoBack} onSelect={controls.goBack}>
          <ArrowLeft className="size-3.5" />
          {t('browser.navigation.back', 'Back')}
        </DropdownMenuItem>
      ) : null}
      {forwardFolded ? (
        <DropdownMenuItem disabled={!controls.canGoForward} onSelect={controls.goForward}>
          <ArrowRight className="size-3.5" />
          {t('browser.navigation.forward', 'Forward')}
        </DropdownMenuItem>
      ) : null}
      {showFoldedReload ? (
        <DropdownMenuItem onSelect={controls.reload}>
          {reloadShowsStop ? <X className="size-3.5" /> : <RefreshCw className="size-3.5" />}
          {reloadLabel ?? t('browser.navigation.reload', 'Reload')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  ) : null

  return (
    <BrowserNavigationControlRow
      rowRef={rowRef}
      controls={controls}
      leading={leading}
      addressSlot={addressSlot}
      reloadControl={reloadControl}
      reloadLabel={reloadLabel}
      reloadShowsStop={reloadShowsStop}
      hideBack={backFolded}
      hideForward={forwardFolded}
      hideReload={reloadFolded}
      showTourAnchors={showTourAnchors}
    >
      {shareControl}
      {showsAnnotate && !annotateFolded ? (
        elementTools ? (
          <BrowserAnnotateToolButton
            tools={elementTools}
            markup={markup}
            notes={notes}
            showTourAnchors={showTourAnchors}
          />
        ) : (
          <MarkupDrawButton
            onClick={markup.onToggle}
            disabled={markup.disabled}
            active={markup.active}
            surfaceActive={markup.canShowDiscoveryHint}
          />
        )
      ) : null}
      {openExternal && !openExternalFolded ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Why: wrap in a span so the tooltip still fires when disabled. */}
            <span className="inline-flex shrink-0">
              <Button
                size="icon-xs"
                variant="muted-field-icon"
                disabled={!openExternal.onOpen}
                onClick={() => openExternal.onOpen?.()}
                aria-label={openExternalLabel}
              >
                <ExternalLink className="size-3.5" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {openExternalLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <span
        className="flex shrink-0 items-center"
        // Keep the browsing tour's annotate step anchored to ⋯ when the annotate button itself is folded.
        {...(showTourAnchors && annotateFolded && elementTools
          ? { 'data-contextual-tour-target': 'browser-annotation-control' }
          : {})}
      >
        {extensionActions?.(folded.has('extensions'), overflowTriggerRef)}
        {overflowMenu({
          triggerRef: overflowTriggerRef,
          deferUntilClose,
          onMenuCloseAutoFocus,
          navigationItems,
          annotateToolItems: showsAnnotate ? (
            <BrowserAnnotateToolMenuItems
              tools={elementTools}
              markup={markup}
              notes={notes}
              includeAnnotate={annotateFolded}
            />
          ) : null
        })}
      </span>
    </BrowserNavigationControlRow>
  )
}

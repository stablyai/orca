import { useRef } from 'react'
import { ArrowLeft, ArrowRight, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  BrowserNavigationControlRow,
  type BrowserNavigationControls
} from './browser-navigation-control-row'
import {
  type BrowserChromeFoldStage,
  useBrowserChromeToolFold
} from './use-browser-chrome-tool-fold'
import {
  BrowserAnnotateToolButton,
  BrowserAnnotateToolMenuItems,
  type BrowserChromeElementTools,
  type BrowserChromeMarkupTool,
  type BrowserChromeNoteActions
} from './browser-annotate-tool-button'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { useFloatingSplitTabClose } from '@/components/floating-terminal/workspace/use-floating-split-tab-close'
import { MarkupDrawButton } from '../../annotate/markup-tools/MarkupDrawButton'

const BASE_FOLD_STAGES: readonly BrowserChromeFoldStage[] = [
  'annotate',
  'forward',
  'reload',
  'back'
]
const EXTENSION_FOLD_STAGES: readonly BrowserChromeFoldStage[] = ['extensions', ...BASE_FOLD_STAGES]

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
  overflowMenu,
  closeTabOwner,
  showTourAnchors = false
}: {
  controls: BrowserNavigationControls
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
  notes?: BrowserChromeNoteActions | null
  /** Share beside a document chip, which can't hold a nested button the way the address field does. */
  shareControl?: React.ReactNode
  overflowMenu: (props: BrowserChromeOverflowMenuProps) => React.ReactNode
  /** The page whose tab the toolbar X closes in a floating split, where the panel's one tab row may be showing another split. */
  closeTabOwner: { worktreeId: string; browserPageId: string }
  /** Only the browsing pane anchors the contextual tour; a second anchor would steal its steps. */
  showTourAnchors?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const closeTab = useFloatingSplitTabClose(closeTabOwner.worktreeId, (state) =>
    resolveBrowserSourceUnifiedTab(state, closeTabOwner.browserPageId, closeTabOwner.worktreeId)
  )
  const rowRef = useRef<HTMLDivElement>(null)
  const overflowTriggerRef = useRef<HTMLButtonElement>(null)
  const folded = useBrowserChromeToolFold(
    rowRef,
    extensionActions == null ? BASE_FOLD_STAGES : EXTENSION_FOLD_STAGES
  )
  const backFolded = folded.has('back')
  const forwardFolded = folded.has('forward')
  const reloadFolded = folded.has('reload')
  const annotateFolded = folded.has('annotate')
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
      {!annotateFolded ? (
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
          annotateToolItems: (
            <BrowserAnnotateToolMenuItems
              tools={elementTools}
              markup={markup}
              notes={notes}
              includeAnnotate={annotateFolded}
            />
          )
        })}
      </span>
      {closeTab ? (
        <>
          <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
          <Button
            size="icon-xs"
            variant="muted-field-icon"
            onClick={closeTab.onSelect}
            title={closeTab.label}
            aria-label={closeTab.label}
          >
            <X className="size-3.5" />
          </Button>
        </>
      ) : null}
    </BrowserNavigationControlRow>
  )
}

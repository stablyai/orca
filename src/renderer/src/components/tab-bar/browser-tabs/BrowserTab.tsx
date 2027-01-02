import React, { useEffect, useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { Volume2, VolumeX } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { TabHoverCard } from '../strip/TabHoverCard'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import type { TabDragItemData } from '../../tab-group/drag/tab-drag-data'
import {
  getDropIndicatorClasses,
  getTabRootStateClasses,
  type DropIndicator,
  INACTIVE_TAB_CLOSE_BUTTON_CLASSES
} from '../strip/drop-indicator'
import { preventMiddleButtonDefault } from '../strip/middle-button-default-guard'
import '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { TAB_LABEL_WIDTH_CLASSES } from '../strip/tab-width-rules'
import { tabAccessibleName, useActiveTabPrefix } from '../strip/active-tab-accessibility'
import { useTabStripSlotProps } from '../strip/use-tab-strip-slot-props'
import { useTabStripActivation } from '../strip/tab-strip-activation'
import { useTabContextMenuOpening } from '../strip/tab-context-menu-opening'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { TabLeadingIcon, type TabLeadingIconSpec } from '../strip/TabLeadingIcon'
import {
  useBrowserAgentControllerHost,
  useBrowserAgentDrivesAnyPage
} from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { useBrowserPagesHaveHeldPrompt } from '../../browser-pane/page-prompts/browser-page-prompt-held-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'

const LazyBrowserTabContextMenu = lazyWithLocalRetry(
  () => import('./BrowserTabContextMenu').then((m) => ({ default: m.BrowserTabContextMenu })),
  { reloadKey: 'browser-tab-context-menu' }
)

import { browserTabPreview, getBrowserTabLabel } from './browser-tab-label'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { appStoreActions } from '@/store/actions'
import { TabCloseGlyph } from '../strip/TabCloseGlyph'

export default function BrowserTab({
  tab,
  isActive,
  isPinned,
  tabCount,
  onActivate,
  onClose,
  onCloseOthers,
  onDuplicate,
  onTogglePin,
  dragData,
  dropIndicator
}: {
  tab: BrowserWorkspace
  isActive: boolean
  isPinned: boolean
  hasTabsToRight: boolean
  hasTabsToLeft: boolean
  tabCount: number
  onActivate: () => void
  onClose: () => void
  onCloseOthers: () => void
  onCloseToRight: () => void
  onCloseToLeft: () => void
  onCloseSplitPane?: () => void
  onDuplicate?: () => void
  onTogglePin: () => void
  dragData: TabDragItemData
  dropIndicator?: DropIndicator
}): React.JSX.Element {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const hasOpenedMenu = useLatchedOpen(menuOpen)

  const tabLabel = getBrowserTabLabel(tab, t)
  const preview = browserTabPreview(tab, tabLabel, t)
  const audible = useAppStoreFields(['browserPagesByWorkspace', 'browserAudiblePageIds'], (s) =>
    (s.browserPagesByWorkspace[tab.id] ?? []).some((page) => s.browserAudiblePageIds[page.id])
  )
  const audioMuted = useAppStoreKey('browserAudioMutedTabIds', (browserAudioMutedTabIds) =>
    Boolean(browserAudioMutedTabIds[tab.id])
  )
  // Why: a muted tab keeps its icon after sound stops, so it can be unmuted from the strip.
  const showAudioControl = audible || audioMuted
  const setBrowserTabAudioMuted = appStoreActions.setBrowserTabAudioMuted
  const toggleAudioMutedLabel = audioMuted
    ? t('components.tab.bar.BrowserTab.unmuteTab', 'Unmute')
    : t('components.tab.bar.BrowserTab.muteTab', 'Mute')
  const tabPageIds =
    tab.pageIds && tab.pageIds.length > 0 ? tab.pageIds : [tab.activePageId ?? tab.id]
  const agentDriving = useBrowserAgentDrivesAnyPage(tabPageIds)
  const controllerHost = useBrowserAgentControllerHost(tabPageIds)
  const hasPendingPrompt = useBrowserPagesHaveHeldPrompt(tabPageIds)
  const agentDrivingLabel = controllerHost
    ? t('browserTab.controlledByHost', 'Controlled by {{host}}', { host: controllerHost })
    : t('browserTab.agentDriving', 'An agent is using this page')
  const pendingPromptLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  const leadingIcon: TabLeadingIconSpec = {
    kind: 'browser',
    faviconUrl: tab.faviconUrl,
    loading: tab.loading && !tab.loadError && !isBlankBrowserUrl(tab.url),
    agentDriving,
    agentDrivingLabel
  }
  // Keep dragged tabs anchored; only the insertion bar moves.
  const { attributes, listeners, setNodeRef } = useSortable({
    id: tab.id,
    data: { ...dragData, leadingIcon }
  })

  // Webview clicks bypass renderer pointerdown, so window blur dismisses menus Radix cannot detect as outside clicks.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [menuOpen])

  // Activate on pointer-up so drag gestures cannot switch tabs mid-drag.
  const {
    onPointerDown: onTabPointerDown,
    retirePendingActivation,
    onKeyDown: onTabKeyDown
  } = useTabStripActivation({ onActivate })
  const handleMenuOpenChange = useTabContextMenuOpening(
    dragData.worktreeId,
    setMenuOpen,
    retirePendingActivation
  )
  const prefix = useActiveTabPrefix(isActive, 'browser')
  const slotProps = useTabStripSlotProps(tab.id, isActive)

  const tabRoot = (
    <div
      ref={setNodeRef}
      data-tab-id={tab.id}
      aria-current={prefix ? true : undefined}
      aria-label={
        prefix
          ? tabAccessibleName(
              prefix,
              tabLabel,
              agentDriving && agentDrivingLabel,
              hasPendingPrompt && pendingPromptLabel
            )
          : undefined
      }
      data-active={isActive ? 'true' : 'false'}
      data-closes-on-middle-click={!isPinned}
      data-pinned={isPinned ? 'true' : 'false'}
      {...attributes}
      {...listeners}
      className={`w-full group relative flex items-center h-pill px-2 text-xs cursor-pointer select-none ${getDropIndicatorClasses(dropIndicator ?? null)} ${getTabRootStateClasses(isActive, { agentDriving })}`}
      onKeyDown={onTabKeyDown}
      onPointerDown={(e) => {
        onTabPointerDown(
          e,
          listeners?.onPointerDown as ((event: React.PointerEvent<Element>) => void) | undefined
        )
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
        }
      }}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          e.stopPropagation()
          if (isPinned) {
            return
          }
          onClose()
        }
      }}
    >
      {/* Keep browser identity distinct on inactive tabs too; muted icons look disabled. */}
      <TabLeadingIcon spec={leadingIcon} isActive={isActive} />
      {/* Let the full title size the tab. Only its visible text gives way to the speaker. */}
      <span className="relative mr-1 flex min-w-0 flex-1 items-center">
        <span
          className={`${TAB_LABEL_WIDTH_CLASSES} ${showAudioControl ? 'max-w-[calc(100%-1rem)]' : ''}`}
        >
          {tabLabel}
        </span>
        {showAudioControl && (
          <button
            type="button"
            aria-label={toggleAudioMutedLabel}
            className="absolute right-0 flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setBrowserTabAudioMuted(tab.id, !audioMuted)
            }}
          >
            {audioMuted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
          </button>
        )}
      </span>
      {hasPendingPrompt && (
        <span
          data-browser-tab-prompt-badge=""
          role="img"
          aria-label={pendingPromptLabel}
          className="mr-1 size-1.5 shrink-0 rounded-full bg-unread"
        />
      )}
      <button
        type="button"
        aria-label={t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')}
        className={`flex items-center justify-center w-4 h-4 rounded-sm shrink-0 ${
          isActive || isPinned
            ? 'text-muted-foreground hover:text-foreground hover:bg-muted'
            : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
        }`}
        data-tab-close-button="true"
        {...keepFocusPressProps}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <TabCloseGlyph isPinned={isPinned} />
      </button>
    </div>
  )

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleMenuOpenChange} modal={false}>
      <ContextMenuTrigger asChild>
        <div
          {...slotProps}
          data-agent-driving={agentDriving ? '' : undefined}
          onContextMenu={() => {
            window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
            handleMenuOpenChange(true)
          }}
        >
          {menuOpen ? (
            tabRoot
          ) : (
            <TabHoverCard
              title={preview.title}
              singleLine
              programNameIsProse={hasPendingPrompt || agentDriving}
              icon={<BrowserFavicon faviconUrl={tab.faviconUrl} className="size-4" />}
              programName={
                hasPendingPrompt
                  ? pendingPromptLabel
                  : agentDriving
                    ? agentDrivingLabel
                    : preview.program
              }
            >
              {tabRoot}
            </TabHoverCard>
          )}
        </div>
      </ContextMenuTrigger>
      {hasOpenedMenu ? (
        <LazyOverlayBoundary
          boundaryId="tab.browser-context-menu"
          openKey={menuOpen}
          onFail={() => setMenuOpen(false)}
        >
          <LazyBrowserTabContextMenu
            fallback={null}
            tab={tab}
            unifiedTabId={dragData.unifiedTabId}
            groupId={dragData.groupId}
            isPinned={isPinned}
            tabCount={tabCount}
            showAudioControl={showAudioControl}
            audioMuted={audioMuted}
            toggleAudioMutedLabel={toggleAudioMutedLabel}
            onToggleAudioMuted={() => setBrowserTabAudioMuted(tab.id, !audioMuted)}
            onDuplicate={onDuplicate}
            onTogglePin={onTogglePin}
            onClose={onClose}
            onCloseOthers={onCloseOthers}
            onOpenExternally={(url) => void window.api.shell.openUrl(url)}
          />
        </LazyOverlayBoundary>
      ) : null}
    </ContextMenu>
  )
}

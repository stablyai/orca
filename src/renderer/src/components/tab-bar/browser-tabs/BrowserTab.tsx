import React, { useEffect, useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { X, Volume2, VolumeX, Monitor } from 'lucide-react'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { TabHoverCard } from '../strip/TabHoverCard'
import '../../../../../shared/orca-profiles/constants'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { isCloudRemoteDesktopTabUrl } from '../../../../../shared/hosted-sandbox/cloud-remote-desktop'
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
import { useTabStripSlotProps } from '../strip/use-tab-strip-slot-props'
import { useTabStripActivation } from '../strip/tab-strip-activation'
import { useTabContextMenuOpening } from '../strip/tab-context-menu-opening'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { TabLeadingIcon, type TabLeadingIconSpec } from '../strip/TabLeadingIcon'
import {
  useBrowserAgentControllerHost,
  useBrowserAgentDrivesAnyPage
} from '../../browser-pane/agent-cursor/browser-agent-activity-state'
import { useBrowserPagesHaveHeldPrompt } from '../../browser-pane/page-prompts/browser-page-prompt-held-state'
import { useAppStore } from '@/store/index'

const LazyBrowserTabContextMenu = lazyWithRetry(
  () => import('./BrowserTabContextMenu').then((m) => ({ default: m.BrowserTabContextMenu })),
  { reloadKey: 'browser-tab-context-menu' }
)

import { formatBrowserTabUrlLabel, getBrowserTabLabel } from './browser-tab-label'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { appStoreActions } from '@/store/actions'

export default function BrowserTab({
  tab,
  isActive,
  isPinned,
  tabCount,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseSplitPane,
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
  const isRemoteDesktop = isCloudRemoteDesktopTabUrl(tab.url)
  const audible = useAppStore((s) =>
    (s.browserPagesByWorkspace[tab.id] ?? []).some((page) => s.browserAudiblePageIds[page.id])
  )
  const audioMuted = useAppStore((s) => Boolean(s.browserAudioMutedTabIds[tab.id]))
  // Why: a muted tab keeps its icon after sound stops, so it can be unmuted from the strip.
  const showAudioControl = audible || audioMuted
  const setBrowserTabAudioMuted = appStoreActions.setBrowserTabAudioMuted
  const toggleAudioMutedLabel = audioMuted
    ? t('components.tab.bar.BrowserTab.unmuteTab', 'Unmute Tab')
    : t('components.tab.bar.BrowserTab.muteTab', 'Mute Tab')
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

  useEffect(() => {
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [])

  // Webview clicks bypass renderer pointerdown, so window blur dismisses menus Radix cannot detect as outside clicks.
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [menuOpen])

  // Activate on pointer-up so drag gestures cannot switch tabs mid-drag.
  const {
    onPointerDown: onTabPointerDown,
    retirePendingActivation,
    onKeyDown: onTabKeyDown
  } = useTabStripActivation({ onActivate })
  const handleMenuOpenChange = useTabContextMenuOpening(setMenuOpen, retirePendingActivation)
  const slotProps = useTabStripSlotProps(tab.id, isActive)

  const tabRoot = (
    <div
      ref={setNodeRef}
      data-tab-id={tab.id}
      data-active={isActive ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      {...attributes}
      {...listeners}
      className={`w-full group relative flex items-center h-pill px-2 text-xs cursor-pointer select-none ${getDropIndicatorClasses(dropIndicator ?? null)} ${getTabRootStateClasses(isActive)}`}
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
      {isRemoteDesktop && !agentDriving ? (
        <Monitor className="mr-1 size-3 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <TabLeadingIcon spec={leadingIcon} isActive={isActive} />
      )}
      <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1`}>{tabLabel}</span>
      {hasPendingPrompt && (
        <span
          data-browser-tab-prompt-badge=""
          role="img"
          aria-label={pendingPromptLabel}
          className="mr-1 size-1.5 shrink-0 rounded-full bg-unread"
        />
      )}
      {showAudioControl && (
        // Why: unlike close, stays visible on inactive tabs; finding the playing tab is the point.
        <button
          type="button"
          aria-label={toggleAudioMutedLabel}
          className="flex items-center justify-center w-4 h-4 rounded-sm shrink-0 text-muted-foreground hover:text-foreground hover:bg-muted"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            setBrowserTabAudioMuted(tab.id, !audioMuted)
          }}
        >
          {audioMuted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
        </button>
      )}
      {!isPinned && (
        <button
          type="button"
          aria-label={t('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')}
          className={`flex items-center justify-center w-4 h-4 rounded-sm shrink-0 ${
            isActive
              ? 'text-muted-foreground hover:text-foreground hover:bg-muted'
              : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
          }`}
          {...keepFocusPressProps}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  )

  return (
    <ContextMenu open={menuOpen} onOpenChange={handleMenuOpenChange} modal={false}>
      <ContextMenuTrigger asChild>
        <div
          {...slotProps}
          onContextMenu={() => {
            window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
            handleMenuOpenChange(true)
          }}
        >
          {menuOpen ? (
            tabRoot
          ) : (
            <TabHoverCard
              title={tabLabel}
              showWhenUnclipped={controllerHost !== null || hasPendingPrompt}
              icon={
                isRemoteDesktop ? (
                  <Monitor className="size-4 text-muted-foreground" aria-hidden />
                ) : (
                  <BrowserFavicon faviconUrl={tab.faviconUrl} className="size-4" />
                )
              }
              programName={
                hasPendingPrompt
                  ? pendingPromptLabel
                  : agentDriving
                    ? agentDrivingLabel
                    : isBlankBrowserUrl(tab.url)
                      ? t('tabHoverCard.browser', 'Browser')
                      : formatBrowserTabUrlLabel(redactKagiSessionToken(tab.url), t)
              }
            >
              {tabRoot}
            </TabHoverCard>
          )}
        </div>
      </ContextMenuTrigger>
      {hasOpenedMenu ? (
        <React.Suspense fallback={null}>
          <LazyBrowserTabContextMenu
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
            onCloseSplitPane={onCloseSplitPane}
            onOpenExternally={(url) => void window.api.shell.openUrl(url)}
          />
        </React.Suspense>
      ) : null}
    </ContextMenu>
  )
}

import { TerminalPaneRecentImages } from './TerminalRecentImages'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PaneTitleOverlayRect } from './pane-title-overlay-rects'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type { CSSProperties, RefObject } from 'react'
import { MessageSquarePlus, SquareSplitVertical, SquareTerminal, X } from 'lucide-react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  canCloseTerminalPane,
  terminalPaneCloseLabel
} from '../layout/close/terminal-pane-close-affordance'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { TerminalPaneHeaderDropSurface } from '../input/file-drop/TerminalPaneHeaderDropSurface'
import { TerminalPaneResumeInChatButton } from '../chat/TerminalPaneResumeInChatButton'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { NativeChatSettingsButton } from '../../native-chat/appearance/NativeChatSettingsButton'
import { PaneHeaderTitle } from './PaneHeaderTitle'
import { usePaneHeaderTabSources } from './use-pane-header-title'
import {
  SESSION_RESTORED_BANNER_TEXT,
  SESSION_RESUME_UNAVAILABLE_BANNER_TEXT
} from '../session-restore/SessionRestoredBanner'
import type { SessionRestoredBannerPaneReasons } from '../session-restore/session-restored-banner-pane-state'

function restoredNotice(reasons: SessionRestoredBannerPaneReasons, paneId: number): string | null {
  const reason = reasons.get(paneId)
  if (!reason) {
    return null
  }
  return reason === 'resume-unavailable'
    ? SESSION_RESUME_UNAVAILABLE_BANNER_TEXT
    : SESSION_RESTORED_BANNER_TEXT
}

/** A covered pane's header takes the cover's surface polarity and, when set, its background. */
export type CoveredPaneHeader = { surface: 'light' | 'dark'; titleBg?: string }

type TerminalPaneHeaderOverlayProps = {
  tabId: string
  worktreeId: string
  cwd: string
  showAlwaysOnHeaders: boolean
  /** Used by ephemeral one-off command terminals that omit the header affordance. */
  showSplitButton?: boolean
  isTabPinned: boolean
  paneCount: number
  /** Reserved title row with derived title and actions, keeping controls clear of row-one TUI content. */
  hasPaneHeader: boolean
  activePaneId: number | null | undefined
  /** Headers of panes drawn over by a cover (native chat, TSP surface), keyed by pane id: they follow the cover, not the terminal. */
  coveredPaneHeaders?: ReadonlyMap<number, CoveredPaneHeader>
  panes: readonly ManagedPane[]
  paneTitles: Readonly<Record<number, string>>
  /** Pane headers cover the pane's restore banner, so they carry its notice instead. */
  sessionRestoredBannerPaneIds: SessionRestoredBannerPaneReasons
  paneTitleOverlayRects: Readonly<Record<number, PaneTitleOverlayRect>>
  renamingPaneId: number | null
  renameValue: string
  renameInputRef: RefObject<HTMLInputElement | null>
  titleUsesLightSurface: boolean
  paneTitleBackground: string
  terminalContentVisible: boolean
  hiddenStartupStyle: CSSProperties
  managerRef: RefObject<PaneManager | null>
  paneTransportsRef: RefObject<Map<number, PtyTransport>>
  /** True for native chat’s return-to-terminal control; entering chat uses the conversation action. */
  canShowTerminal?: boolean
  /** Flip the active pane from the native chat view back to the terminal. */
  onShowTerminal?: () => void
  /** Offers the tab menu's "Switch to Chat" for the active pane's own conversation. */
  canResumeInNewNativeChat?: boolean
  canContinueAgentSessionInNewSession?: boolean
  onContinueAgentSessionInNewSession?: (pane: ManagedPane) => void
  onSplitPane: (pane: ManagedPane, direction: 'vertical' | 'horizontal') => void
  onBeginPaneDrag: (paneId: number, handle: HTMLElement, event: PointerEvent) => void
  onActivatePaneTitleInteraction: (paneId: number) => void
  onPaneTitleContextMenu: (event: React.MouseEvent<HTMLElement>, paneId: number) => void
  onStartRename: (paneId: number, prefill?: string) => void
  onRemoveTitle: (paneId: number) => void
  onClosePane: (paneId: number) => void
  onRenameValueChange: (value: string) => void
  onRenameSubmit: () => void
  onRenameCancel: () => void
  onRenameBlur: () => void
}

export default function TerminalPaneHeaderOverlay({
  tabId,
  worktreeId,
  cwd,
  showAlwaysOnHeaders,
  showSplitButton = true,
  isTabPinned,
  paneCount,
  hasPaneHeader,
  activePaneId,
  coveredPaneHeaders,
  panes,
  paneTitles,
  sessionRestoredBannerPaneIds,
  paneTitleOverlayRects,
  renamingPaneId,
  renameValue,
  renameInputRef,
  titleUsesLightSurface,
  paneTitleBackground,
  terminalContentVisible,
  hiddenStartupStyle,
  managerRef,
  paneTransportsRef,
  canShowTerminal,
  onShowTerminal,
  canResumeInNewNativeChat,
  canContinueAgentSessionInNewSession,
  onContinueAgentSessionInNewSession,
  onSplitPane,
  onBeginPaneDrag,
  onActivatePaneTitleInteraction,
  onPaneTitleContextMenu,
  onStartRename,
  onRemoveTitle,
  onClosePane,
  onRenameValueChange,
  onRenameSubmit,
  onRenameCancel,
  onRenameBlur
}: TerminalPaneHeaderOverlayProps): React.JSX.Element {
  const t = useTranslate()
  const recentImagesEnabled =
    useAppStoreKey('settings', (s) => s?.terminalDroppedImagesPreview) !== false
  const tabSources = usePaneHeaderTabSources(tabId, worktreeId)
  const splitRightLabel = t(
    'auto.components.terminal.pane.TerminalContextMenu.20e565d865',
    'Split Terminal Right'
  )

  const renderPaneHeader = (
    pane: ManagedPane,
    chips: React.JSX.Element | null
  ): React.JSX.Element | null => {
    const title = paneTitles[pane.id]
    const isEditing = renamingPaneId === pane.id
    const overlayRect = paneTitleOverlayRects[pane.id]
    const isActivePane = activePaneId === pane.id
    const coverHeader = coveredPaneHeaders?.get(pane.id)
    const isChromeless = showAlwaysOnHeaders && !title && !isEditing && !hasPaneHeader
    const showHeader =
      overlayRect && (showAlwaysOnHeaders || hasPaneHeader || Boolean(title) || isEditing)
    const closeLabel = terminalPaneCloseLabel(paneCount, t)
    // Titled split panes use X to clear titles; titled single panes still need a close control.
    const showCloseButton =
      showAlwaysOnHeaders &&
      (paneCount > 1 ? !title : canCloseTerminalPane({ paneCount, showSplitButton, isTabPinned }))
    if (!showHeader || !overlayRect) {
      return null
    }

    return (
      <TerminalPaneHeaderDropSurface
        destination={{ pane, tabId, worktreeId, cwd, managerRef, paneTransportsRef }}
        className="pane-title-bar"
        data-terminal-tab-id={tabId}
        data-pane-title-leaf-id={pane.leafId}
        data-pane-prevent-terminal-focus=""
        data-pane-title-surface={coverHeader?.surface}
        {...(isActivePane ? { 'data-active-pane': '' } : {})}
        {...(isChromeless ? { 'data-chromeless': '' } : {})}
        {...(isEditing ? { 'data-editing': '' } : {})}
        {...(hasPaneHeader ? { 'data-pane-header': '' } : {})}
        onPointerDownCapture={
          title || isEditing || hasPaneHeader
            ? (event) => {
                if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
                  onActivatePaneTitleInteraction(pane.id)
                }
              }
            : undefined
        }
        onContextMenuCapture={(event) => onPaneTitleContextMenu(event, pane.id)}
        style={{
          left: overlayRect.left,
          top: overlayRect.top,
          width: overlayRect.width,
          ['--orca-pane-title-bg' as string]: coverHeader?.titleBg
        }}
      >
        {isEditing ? (
          <ImeInput
            ref={renameInputRef}
            className="pane-title-input"
            aria-label={t('auto.components.terminal.pane.TerminalPane.7dbbfcbecc', 'Pane title')}
            placeholder={t('auto.components.terminal.pane.TerminalPane.7dbbfcbecc', 'Pane title')}
            value={renameValue}
            onChange={(event) => onRenameValueChange(event.target.value)}
            onKeyDown={(event) => {
              // Wait for non-composition Enter so accepting a CJK IME candidate cannot commit the rename.
              if (isImeCompositionKeyDown(event)) {
                return
              }
              if (event.key === 'Enter') {
                onRenameSubmit()
              } else if (event.key === 'Tab') {
                // Commit Tab explicitly because headless/SSH focus may not blur; submitting closes the editor and makes later blur inert.
                onRenameSubmit()
              } else if (event.key === 'Escape') {
                onRenameCancel()
              }
            }}
            onBlur={onRenameBlur}
          />
        ) : (
          <>
            <div className="pane-title-main flex min-w-0 flex-1 self-stretch">
              {hasPaneHeader ? (
                <PaneHeaderTitle
                  tabId={tabId}
                  leafId={pane.leafId}
                  paneId={pane.id}
                  isActivePane={isActivePane}
                  userTitle={title}
                  folderPath={cwd}
                  tabSources={tabSources}
                  notice={restoredNotice(sessionRestoredBannerPaneIds, pane.id)}
                  onStartRename={onStartRename}
                />
              ) : title ? (
                <button
                  type="button"
                  className="pane-title-text"
                  onClick={() => onStartRename(pane.id)}
                  aria-label={t(
                    'auto.components.terminal.pane.TerminalPane.cc5a2dc706',
                    'Edit pane title: {{value0}}',
                    { value0: title }
                  )}
                >
                  {title}
                </button>
              ) : null}
              {paneCount > 1 && !isChromeless && (
                <div
                  className="pane-title-drag-handle"
                  aria-hidden="true"
                  onPointerDown={(event) => {
                    onBeginPaneDrag(pane.id, event.currentTarget, event.nativeEvent)
                  }}
                />
              )}
              {showAlwaysOnHeaders && !(isActivePane && canShowTerminal) && chips}
            </div>
            {/* Actions belong to the active tab; visible inactive groups show titles only. */}
            {showAlwaysOnHeaders ? (
              <div className="pane-title-actions flex shrink-0 items-center">
                {canContinueAgentSessionInNewSession && isActivePane ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="pane-title"
                        size="icon-xs"
                        aria-label={t(
                          'components.agentSessionContinuation.handOffToAnotherAgent',
                          'Hand off to agent'
                        )}
                        onClick={(event) => {
                          event.stopPropagation()
                          onContinueAgentSessionInNewSession?.(pane)
                        }}
                      >
                        <MessageSquarePlus className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={4}>
                      {t(
                        'components.agentSessionContinuation.handOffToAnotherAgent',
                        'Hand off to agent'
                      )}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                {canShowTerminal && isActivePane ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="pane-title"
                        size="icon-xs"
                        aria-label={t(
                          'components.native-chat.toggle.showTerminal',
                          'Show terminal'
                        )}
                        onClick={(event) => {
                          event.stopPropagation()
                          onShowTerminal?.()
                        }}
                      >
                        <SquareTerminal className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={4}>
                      {t('components.native-chat.toggle.showTerminal', 'Show terminal')}
                    </TooltipContent>
                  </Tooltip>
                ) : canResumeInNewNativeChat && isActivePane ? (
                  <TerminalPaneResumeInChatButton
                    tabId={tabId}
                    worktreeId={worktreeId}
                    paneKey={makePaneKey(tabId, pane.leafId)}
                  />
                ) : null}
                {showSplitButton ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="pane-title"
                        size="icon-xs"
                        data-contextual-tour-target={
                          isActivePane ? 'terminal-pane-split-target' : undefined
                        }
                        aria-label={splitRightLabel}
                        onClick={(event) => {
                          event.stopPropagation()
                          onSplitPane(pane, 'vertical')
                        }}
                      >
                        <SquareSplitVertical className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={4}>
                      {splitRightLabel}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                {title ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="pane-title-close"
                        size="icon-xs"
                        onClick={(event) => {
                          event.stopPropagation()
                          onRemoveTitle(pane.id)
                        }}
                        aria-label={t(
                          'auto.components.terminal.pane.TerminalPane.f984ab2a30',
                          'Remove pane title: {{value0}}',
                          { value0: title }
                        )}
                      >
                        <X className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={4}>
                      {t('auto.components.terminal.pane.TerminalPane.ac112e9036', 'Remove title')}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                {showCloseButton ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="pane-title-close"
                        size="icon-xs"
                        onClick={(event) => {
                          event.stopPropagation()
                          onClosePane(pane.id)
                        }}
                        aria-label={closeLabel}
                      >
                        <X className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={4}>
                      {closeLabel}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                {canShowTerminal && isActivePane ? <NativeChatSettingsButton /> : null}
              </div>
            ) : null}
          </>
        )}
      </TerminalPaneHeaderDropSurface>
    )
  }

  return (
    <div
      className="pane-title-overlay-layer"
      data-pane-title-surface={titleUsesLightSurface ? 'light' : 'dark'}
      style={{
        display: terminalContentVisible ? undefined : 'none',
        ['--orca-pane-title-bg' as string]: paneTitleBackground,
        ...hiddenStartupStyle
      }}
    >
      {panes.map((pane) => (
        <TerminalPaneRecentImages
          key={makePaneKey(tabId, pane.leafId)}
          pane={pane}
          worktreeId={worktreeId}
          worktreePath={cwd}
          sourceTabId={tabId}
          enabled={recentImagesEnabled && terminalContentVisible}
          renderHeader={(chips) => renderPaneHeader(pane, chips)}
        />
      ))}
    </div>
  )
}

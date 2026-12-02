import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { restoreWebglAfterChatCover } from '@/lib/pane-manager/terminal-rendering/pane-webgl-reattach'
import {
  buildTerminalSubagentHeaderEntries,
  reconcileTerminalSubagentViewWithParent,
  resolveTerminalSubagentTranscriptTarget,
  selectTerminalSubagentView,
  type TerminalSubagentViewState
} from '@/lib/agent-session/navigation/terminal-subagent-view-state'
import { useAgentStatus } from '@/runtime/agent-status/use-agent-status'
import { useAppStore } from '@/store/index'
import type { NativeChatSubagentRow } from '../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatComposerHandle } from '../../native-chat/composer/native-chat-composer-types'
import { NativeChatEmptyState } from '../../native-chat/host-access/NativeChatEmptyState'
import { useNativeChatFileLinkContext } from '../../native-chat/links/actions/use-native-chat-file-link-context'
import { useNativeChatImageRuntimeContext } from '../../native-chat/media/images/native-chat-image-runtime-context'
import { useNativeChatRevealLatest } from '../../native-chat/messages/actions/use-native-chat-reveal-latest'
import { NativeChatTabTranscriptScope } from '../../native-chat/native-chat-transcript-scope'
import { NativeChatMessageList } from '../../native-chat/NativeChatMessageList'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../../native-chat/NativeChatSurface'
import { createNativeChatRuntimeSelector } from '../../native-chat/pane/ownership/native-chat-runtime-owner'
import { selectNativeChatViewState } from '../../native-chat/session/status/native-chat-view-state'
import type { NativeChatLiveSession } from '../../native-chat/session/terminal/read/native-chat-live-session-contract'
import { useNativeChatLiveSession } from '../../native-chat/session/terminal/read/use-native-chat-live-session'
import type { NativeChatSubagentSheetControls } from '../../native-chat/subagents/native-chat-open-subagent'
import { NativeChatInSubagentSheet } from '../../native-chat/subagents/native-chat-subagent-sheet-context'
import { NativeChatSubagentSheetHeader } from '../../native-chat/subagents/NativeChatSubagentSheetHeader'
import { NativeChatToolRunWindowProvider } from '../../native-chat/tools/runs/native-chat-tool-run-window-context'
import { useNativeChatSurface } from '../../native-chat/use-native-chat-surface'
import { useCoveredTerminalFocusHandoff } from '../chat/use-covered-terminal-focus-handoff'

const EMPTY_SUBAGENT_ROWS: ReadonlyMap<string, readonly NativeChatSubagentRow[]> = new Map()

export function TerminalSubagentTranscriptOverlay({
  pane,
  paneKey,
  tabId,
  openView,
  isVisible,
  isFocusedPane,
  alsoCoveredByNativeChat
}: {
  pane: Pick<ManagedPane, 'container' | 'terminal'>
  paneKey: string
  tabId: string
  openView: TerminalSubagentViewState
  isVisible: boolean
  isFocusedPane: boolean
  alsoCoveredByNativeChat: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const coverRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<NativeChatComposerHandle>(null)
  const { messageListRef } = useNativeChatRevealLatest()

  useCoveredTerminalFocusHandoff(coverRef, pane.terminal)
  useLayoutEffect(() => {
    if (alsoCoveredByNativeChat) {
      return () => {
        if (pane.terminal.element) {
          pane.terminal.element.inert = true
        }
      }
    }
    return () => restoreWebglAfterChatCover(pane.terminal)
  }, [alsoCoveredByNativeChat, pane.terminal])

  // Sidebar row clicks and dropdown switches leave focus outside xterm; claim cover focus so Esc/Find work immediately.
  useLayoutEffect(() => {
    const cover = coverRef.current
    const active = cover?.ownerDocument.activeElement ?? null
    if (
      isFocusedPane &&
      cover &&
      (active === null || active === cover.ownerDocument.body || !cover.contains(active))
    ) {
      cover.focus({ preventScroll: true })
    }
  }, [isFocusedPane, openView.agentId])

  const parentStatus = useAgentStatus(paneKey)
  useEffect(() => {
    reconcileTerminalSubagentViewWithParent(paneKey, parentStatus)
  }, [paneKey, parentStatus])

  const closeToMain = useCallback(() => {
    selectTerminalSubagentView(paneKey, null)
    if (isFocusedPane && !alsoCoveredByNativeChat) {
      requestAnimationFrame(() => {
        pane.terminal.focus()
      })
    }
  }, [alsoCoveredByNativeChat, isFocusedPane, pane.terminal, paneKey])

  const handleSelectAgent = useCallback(
    (agentId: string | null) => {
      if (agentId === null) {
        closeToMain()
        return
      }
      selectTerminalSubagentView(paneKey, agentId)
    },
    [closeToMain, paneKey]
  )

  const unnamedLabel = t('components.native-chat.subagents.unnamed', 'Subagent')
  const headerEntries = useMemo(
    () => buildTerminalSubagentHeaderEntries(openView, unnamedLabel),
    [openView, unnamedLabel]
  )
  const chain = useMemo(() => [openView.agentId], [openView.agentId])
  const headerControls = useMemo<NativeChatSubagentSheetControls>(
    () => ({ titleId, showWaiting: handleSelectAgent }),
    [handleSelectAgent, titleId]
  )

  const target = useMemo(
    () =>
      resolveTerminalSubagentTranscriptTarget({
        parentAgentType: openView.parentAgentType,
        parentSessionId: openView.parentSessionId,
        parentTranscriptPath: openView.parentTranscriptPath,
        agentId: openView.agentId,
        childTranscriptPath: openView.knownById.get(openView.agentId)?.transcriptPath
      }),
    [openView]
  )

  const selectOwner = useMemo(() => createNativeChatRuntimeSelector(tabId), [tabId])
  const runtimeEnvironmentId = useAppStore(selectOwner)
  const imageRuntimeContext = useNativeChatImageRuntimeContext(tabId)
  const fileLinkContext = useNativeChatFileLinkContext(tabId)

  const session = useNativeChatLiveSession({
    paneKey: `${paneKey}\0subagent:${openView.agentId}`,
    agent: openView.parentAgentType,
    sessionId: target.sessionId,
    transcriptPath: target.transcriptPath,
    runtimeEnvironmentId,
    enabled: isVisible
  })

  const isChildLiveWorking = useMemo(() => {
    if (!parentStatus) {
      return false
    }
    if (
      parentStatus.subagents?.some(
        (subagent) => subagent.id === openView.agentId && subagent.state === 'working'
      )
    ) {
      return true
    }
    return (
      parentStatus.children?.some(
        (child) =>
          (child.providerId ?? child.id) === openView.agentId &&
          child.membership === 'live' &&
          child.state === 'working'
      ) ?? false
    )
  }, [openView.agentId, parentStatus])

  const displaySession = useMemo<NativeChatLiveSession>(() => {
    if (!isChildLiveWorking || session.status === 'error' || session.status === 'working') {
      return session
    }
    return { ...session, status: 'working', hookWorking: true }
  }, [isChildLiveWorking, session])

  const viewState = selectNativeChatViewState(displaySession)
  const isConversation = viewState.kind === 'ready'

  const surface = useNativeChatSurface({
    tabId,
    sessionId: target.sessionId,
    isVisible,
    isFocusedGroup: isFocusedPane,
    composerRef,
    transcriptRef: messageListRef,
    fileLinkContext,
    composerReady: false,
    conversationShown: isConversation,
    menu: { showTerminalPaneActions: false },
    onPointerDownCapture: (event) => {
      if (event.button === 2) {
        event.stopPropagation()
      }
    }
  })

  const handleCoverKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const eventTarget = event.target
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        event.nativeEvent.isComposing ||
        surface.find.isOpen ||
        !(eventTarget instanceof Element) ||
        !event.currentTarget.contains(eventTarget) ||
        isEditableTarget(eventTarget) ||
        eventTarget.closest('[role="menu"], [role="listbox"], [role="dialog"]') !== null
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      closeToMain()
    },
    [closeToMain, surface.find.isOpen]
  )

  return (
    <div
      ref={coverRef}
      tabIndex={-1}
      onKeyDown={handleCoverKeyDown}
      className="@container/subagent-sheet native-chat-pane-shell absolute inset-0 z-30 flex min-h-0 min-w-0 flex-col bg-chat-canvas focus:outline-none"
    >
      <NativeChatTabTranscriptScope
        sessionId={target.sessionId}
        tabId={tabId}
        isVisible={isVisible}
      >
        <NativeChatSurface
          surface={surface}
          working={isChildLiveWorking}
          className="relative min-h-0 flex-1"
        >
          <NativeChatSubagentSheetHeader
            chain={chain}
            entries={headerEntries}
            subagentRows={EMPTY_SUBAGENT_ROWS}
            onOpen={handleSelectAgent}
            controls={headerControls}
          />
          <div className="relative flex min-h-0 flex-1 flex-col">
            <NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />
            {viewState.kind === 'loading' ? (
              <NativeChatEmptyState kind="loading" />
            ) : viewState.kind === 'error' ? (
              <NativeChatEmptyState kind="error" message={viewState.message} />
            ) : viewState.kind === 'empty' ? (
              <p className="flex flex-1 items-center justify-center px-6 text-center text-xs text-chat-foreground-faint">
                {t('components.native-chat.subagents.noSteps', 'No steps yet')}
              </p>
            ) : (
              <NativeChatToolRunWindowProvider isVisible={isVisible} find={surface.find}>
                <NativeChatInSubagentSheet value>
                  <NativeChatMessageList
                    key={openView.agentId}
                    ref={messageListRef}
                    session={displaySession}
                    isVisible={isVisible}
                    isWorking={isChildLiveWorking}
                    expandSignal={false}
                    runtimeContext={imageRuntimeContext}
                  />
                </NativeChatInSubagentSheet>
              </NativeChatToolRunWindowProvider>
            )}
          </div>
        </NativeChatSurface>
      </NativeChatTabTranscriptScope>
    </div>
  )
}

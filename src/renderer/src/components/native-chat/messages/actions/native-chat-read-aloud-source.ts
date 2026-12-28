import { createContext, useContext, useEffect, useMemo, useRef } from 'react'
import { stopReadingAloud, type ReadAloudSource } from '@/lib/speech/read-aloud-player'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { classifyPaneKeyLiveness } from '@/store/slices/agent-status/live-status/agent-status-capacity-eviction'
import { isTerminalTabPresent } from '@/store/terminals/retirement/terminal-tab-retirement'
import {
  NativeChatViewTabContext,
  onNativeChatViewTabRelease
} from '../../pane/ownership/native-chat-view-memory'

/** The chat its replies are read from; undefined where none can close under a reading. */
export const NativeChatReadAloudSourceContext = createContext<ReadAloudSource | undefined>(
  undefined
)

/** A chat tab's readings end when the tab closes or `conversation` is replaced, not when it is hidden. */
export function useStructuredChatReadAloudSource(
  conversation: string
): ReadAloudSource | undefined {
  const tab = useContext(NativeChatViewTabContext)
  const source = useMemo<ReadAloudSource | undefined>(
    () =>
      tab
        ? {
            key: `chat-tab:${tab.tabId}`,
            onRetired: (stop) => onNativeChatViewTabRelease(tab, stop)
          }
        : undefined,
    [tab]
  )
  useStopReadingReplacedConversation(source?.key, conversation)
  return source
}

/** A terminal chat's readings end when its pane closes or its session is replaced. */
export function useTerminalChatReadAloudSource(
  tabId: string,
  paneKey: string,
  sessionId: string | null
): ReadAloudSource {
  const source = useMemo<ReadAloudSource>(
    () => ({
      key: `chat-pane:${paneKey}`,
      onRetired: (stop) =>
        subscribeAppStoreKeys(['tabsByWorktree', 'terminalLayoutsByTabId'], () => {
          const state = useAppStore.getState()
          if (
            !isTerminalTabPresent(state, tabId) ||
            classifyPaneKeyLiveness(state.terminalLayoutsByTabId)(paneKey) === 'dead'
          ) {
            stop()
          }
        })
    }),
    [tabId, paneKey]
  )
  useStopReadingReplacedConversation(source.key, sessionId)
  return source
}

function useStopReadingReplacedConversation(
  sourceKey: string | undefined,
  conversation: string | null
): void {
  const shown = useRef({ sourceKey, conversation })
  useEffect(() => {
    // A session id that is only now known names the same conversation.
    if (conversation === null) {
      return
    }
    const previous = shown.current
    shown.current = { sourceKey, conversation }
    if (
      sourceKey !== undefined &&
      previous.sourceKey === sourceKey &&
      previous.conversation !== null &&
      previous.conversation !== conversation
    ) {
      stopReadingAloud(sourceKey)
    }
  }, [sourceKey, conversation])
}

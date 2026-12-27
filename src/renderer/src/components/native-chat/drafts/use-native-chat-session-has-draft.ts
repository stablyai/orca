import { useCallback } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  nativeChatComposerHasUserContent,
  subscribeToNativeChatPendingAttachments
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'

/** Map an agent row pane key to its composer draft scope, or null when drafts do not apply or cannot be safely attributed. */
function nativeChatSessionDraftScopeKey(
  paneKey: string,
  enabled = true,
  isTitleDerived = false,
  terminalLayout?: TerminalLayoutSnapshot
): string | null {
  if (!enabled) {
    return null
  }
  const sessionId = chatPaneKeySessionId(paneKey)
  if (sessionId) {
    return structuredAgentSessionDraftScopeKey(sessionId)
  }
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return null
  }
  if (!isTitleDerived) {
    return paneKey
  }
  // Title-derived rows inherit transient numeric runtime slots that can drift across split park/remount; only attribute unambiguous single-leaf tabs.
  return terminalLayout?.root?.type === 'leaf' && terminalLayout.root.leafId === parsed.leafId
    ? paneKey
    : null
}

/** Subscribe to whether a single sidebar agent row has unsent composer text, images, or pending uploads. */
export function useNativeChatSessionHasDraft(
  paneKey: string,
  enabled = true,
  isTitleDerived = false
): boolean {
  const titleTabId = enabled && isTitleDerived ? (parsePaneKey(paneKey)?.tabId ?? null) : null
  const terminalLayout = useAppStoreEntry('terminalLayoutsByTabId', titleTabId)
  const scopeKey = nativeChatSessionDraftScopeKey(paneKey, enabled, isTitleDerived, terminalLayout)
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!scopeKey) {
        return () => {}
      }
      const stopDraft = subscribeToNativeChatComposerDraft(scopeKey, listener)
      const stopPending = subscribeToNativeChatPendingAttachments(scopeKey, listener)
      return () => {
        stopDraft()
        stopPending()
      }
    },
    [scopeKey]
  )
  const getSnapshot = useCallback(
    () => (scopeKey ? nativeChatComposerHasUserContent(scopeKey) : false),
    [scopeKey]
  )
  return useAppViewExternalStore(subscribe, getSnapshot)
}

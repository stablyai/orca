// A window's hold on a bot chat's countdown, renewed well inside the host's lease and dropped when it
// ends; and the bot a chat tab belongs to, by the tab's own host, so the same workspace id on two hosts
// never holds or reopens the other's chat.
import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../native-chat/drafts/native-chat-draft-scope'
import { NativeChatViewTabContext } from '../native-chat/pane/ownership/native-chat-view-memory'
import { findBotByWorkspace, useBotForWorkspace } from './bot-workspace'

export const BOT_CHAT_RPC_OPTIONS = { suppressFeatureInteraction: true }

/** Well inside the host's 30 s lease. */
const HOLD_RENEW_MS = 10_000

/** This window, among every desktop holding the same chat; its view and its drafts hold apart. */
const WINDOW = `window:${createNonSecureContextUuid()}`
export const VIEW_HOLDER = `${WINDOW}:view`
export const DRAFT_HOLDER = `${WINDOW}:draft`

/** Holds the chat on its host while `holding`; renews, and lets go when it stops or unmounts. */
export function useBotChatHoldLease(
  hostId: ExecutionHostId | null,
  sessionId: string,
  holder: string,
  holding: boolean
): void {
  useEffect(() => {
    if (!hostId || !holding) {
      return
    }
    const send = (hold: boolean): void => {
      void callBotRpc(
        { hostId },
        'bots.chat.autoCloseHold',
        { sessionId, holder, hold },
        BOT_CHAT_RPC_OPTIONS
      ).catch(() => undefined)
    }
    send(true)
    // The lease's heartbeat: it runs only while this window holds the chat, and stops with it.
    const renew = setInterval(() => send(true), HOLD_RENEW_MS)
    return () => {
      clearInterval(renew)
      send(false)
    }
  }, [hostId, sessionId, holder, holding])
}

export function useHasUnsentMessage(sessionId: string): boolean {
  const scope = structuredAgentSessionDraftScopeKey(sessionId)
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(scope, listener),
    [scope]
  )
  return useSyncExternalStore(subscribe, () => {
    const draft = readNativeChatComposerDraft(scope)
    return (
      draft.text.trim().length > 0 ||
      draft.images.length > 0 ||
      Object.keys(draft.pastedTextFiles ?? {}).length > 0
    )
  })
}

/** The bot whose home holds this chat tab on the tab's own host; none when that host is unknown. */
export function botForChatTab(
  state: Parameters<typeof structuredAgentSessionOwnerForTab>[0],
  bots: readonly Bot[],
  tab: Pick<Tab, 'worktreeId' | 'executionHostId'>
): Bot | null {
  const owner = structuredAgentSessionOwnerForTab(state, tab)
  return owner ? findBotByWorkspace(bots, tab.worktreeId, owner) : null
}

/** The bot of the chat view this renders in, by its tab's host. */
export function useBotOfChatView(): Bot | null {
  const viewTab = useContext(NativeChatViewTabContext)
  const owner = useAppStore((state) => {
    if (!viewTab) {
      return null
    }
    const tab = state.unifiedTabsByWorktree[viewTab.worktreeId]?.find(
      (entry) => entry.id === viewTab.tabId
    )
    return tab ? structuredAgentSessionOwnerForTab(state, tab) : null
  })
  return useBotForWorkspace(owner ? (viewTab?.worktreeId ?? null) : null, owner ?? undefined)
}

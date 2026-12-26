import type { AppState } from '@/store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { isListedThreadChat } from './listed-thread-chats'

/** The host keeps this chat's agent working after its tab closes. */
export function chatKeepsRunningOnClose(state: AppState, chat: Tab): boolean {
  const target = structuredAgentSessionTargetForTab(state, chat)
  return (
    target !== null &&
    getStructuredAgentSessionStatusFeed(target).getSnapshot().get(chat.entityId)
      ?.keepRunningOnClose === true
  )
}

/** Threads still lists this chat after its tab closes, so closing it asks nothing. */
export function threadsListsChat(state: AppState, chat: Tab): boolean {
  return (
    state.settings?.showThreadsSection === true &&
    isListedThreadChat(
      state.activeOrcaProfileId,
      chat,
      structuredAgentSessionOwnerForTab(state, chat)
    )
  )
}

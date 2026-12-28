import { isListedThreadChat } from './listed-thread-chats'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../../../store/index'
import { admitStructuredAgentSession } from '@/lib/agent-session/structured-agent-session-busy'
import {
  structuredAgentSessionTargetForTab,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'

/** Closes a Native Chat tab, asking first when that stops its agent. Settles once it closed or won't. */
export async function closeChatTab(
  worktreeId: string,
  item: Tab,
  options: {
    whenEmptied?: (() => void) | undefined
    skipRunningProcessConfirm?: boolean | undefined
    /** Asks about a busy chat even where Threads still shows it. */
    alwaysConfirmBusy?: boolean
    /** Runs once the close is agreed to, even if the tab went meanwhile; false keeps the tab. */
    beforeClose?: () => Promise<boolean>
  } = {}
): Promise<void> {
  const { whenEmptied, skipRunningProcessConfirm, alwaysConfirmBusy, beforeClose } = options
  const close = () => {
    const state = useAppStore.getState()
    // Checked when the close runs, not only when it was asked for: a hostless Home locks once this
    // app's records arrive, which can land while admission or a confirmation is still pending.
    const live = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === item.id)
    if (isBotChatTab(live ?? item, state)) {
      return
    }
    if (state.closeUnifiedTab(item.id, { recordClose: 'user' })) {
      whenEmptied?.()
    }
  }
  /** Without `beforeClose` the tab is gone when this returns, not only once it settles. */
  const proceed = async (current: () => boolean) => {
    if ((!beforeClose || (await beforeClose())) && current()) {
      close()
    }
  }
  const state = useAppStore.getState()
  const live = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === item.id)
  const target = structuredAgentSessionTargetForTab(state, live ?? item)
  const keepRunning =
    target !== null &&
    getStructuredAgentSessionStatusFeed(target).getSnapshot().get(item.entityId)
      ?.keepRunningOnClose === true
  if (
    skipRunningProcessConfirm ||
    keepRunning ||
    state.settings?.skipCloseTerminalWithRunningProcessConfirm === true
  ) {
    return proceed(() => true)
  }
  return admitStructuredAgentSession(
    worktreeId,
    item,
    'close',
    (busy, attempt) =>
      new Promise<void>((resolve) => {
        const confirmed = () => void proceed(attempt.current).finally(resolve)
        if (!busy) {
          return confirmed()
        }
        const chat = live ?? item
        const current = useAppStore.getState()
        if (
          !alwaysConfirmBusy &&
          current.settings?.showThreadsSection === true &&
          isListedThreadChat(
            current.activeOrcaProfileId,
            chat,
            structuredAgentSessionOwnerForTab(current, chat)
          )
        ) {
          return confirmed()
        }
        const { owner, savedName } = resolveStructuredChatTabName(chat, state)
        useRunningTerminalCloseConfirmStore.getState().requestRunningTerminalCloseConfirm({
          // Consent belongs to this attempt; a reused tab ID must not inherit its dialog.
          terminalTabId: createBrowserUuid(),
          copyKind: 'chat-agent',
          agent: chat.agentSessionAgent,
          worktreeId,
          chat: { tabId: chat.id, label: savedName ?? chat.label, owner },
          onConfirm: confirmed,
          onCancel: resolve
        })
      })
  )
}

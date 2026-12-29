import { isListedThreadChat } from './listed-thread-chats'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { editorContentIsReferenced } from '@/store/slices/editor/tabs/workspace-editor-files'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '../../../../store/index'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { requestEditorFileClose } from '@/lib/editor/autosave/editor-autosave'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { closeTerminalTab } from '../../../../components/terminal/tab-lifecycle/terminal-tab-actions'
import { closeWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-close'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { admitStructuredAgentSession } from '@/lib/agent-session/structured-agent-session-busy'
import {
  structuredAgentSessionTargetForTab,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'

export function createWorkspaceTabCloseCommands({
  worktreeId,
  groupTabs
}: {
  worktreeId: string
  groupTabs: Tab[]
}) {
  const { closeUnifiedTab } = useAppStore.getState()

  const closeEditorIfUnreferenced = (
    entityId: string,
    closingTabId: string,
    whenEmptied: (() => void) | null,
    pinConfirmed?: boolean
  ) => {
    const otherReference = editorContentIsReferenced(useAppStore.getState(), entityId, closingTabId)
    if (!otherReference && needsSavePromptOnClose(useAppStore.getState(), entityId)) {
      // Why: route through Terminal.tsx so the unsaved-confirmation save/discard queue stays centralized across all close paths.
      requestEditorFileClose(entityId, {
        tabId: closingTabId,
        pinConfirmed,
        ...(whenEmptied ? { onClosed: whenEmptied } : {})
      })
      return false
    }
    return true
  }

  /** `whenEmptied` is captured by the caller when the close is requested, before any prompt. */
  const closeItem = (
    itemId: string,
    opts?: {
      pinConfirmed?: boolean
      whenEmptied?: () => void
      skipRunningProcessConfirm?: boolean
      beforeClose?: () => boolean
    }
  ) => {
    const item = groupTabs.find((candidate) => candidate.id === itemId)
    if (!item) {
      return
    }
    const whenEmptied = opts?.whenEmptied ?? null
    if (item.contentType === 'agent-session') {
      const close = () => {
        const state = useAppStore.getState()
        // Checked when the close runs, not only when it was asked for: a hostless Home locks once this
        // app's records arrive, which can land while admission or a confirmation is still pending.
        const live = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === item.id)
        if (isBotChatTab(live ?? item, state)) {
          return
        }
        if (
          state.closeUnifiedTab(item.id, { recordClose: 'user', pinConfirmed: opts?.pinConfirmed })
        ) {
          whenEmptied?.()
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
        !opts?.skipRunningProcessConfirm &&
        !keepRunning &&
        state.settings?.skipCloseTerminalWithRunningProcessConfirm !== true
      ) {
        void admitStructuredAgentSession(
          worktreeId,
          item,
          'close',
          (busy, attempt) =>
            new Promise<void>((resolve) => {
              const confirmed = () => {
                try {
                  if (attempt.current()) {
                    close()
                  }
                } finally {
                  resolve()
                }
              }
              if (!busy) {
                return confirmed()
              }
              const chat = live ?? item
              const current = useAppStore.getState()
              // Only skip confirmation when the sidebar currently lists threads (not Workspaces mode).
              const threadsListed =
                current.settings?.experimentalUnifiedSidebar === true
                  ? showsThreadListOnly(current.settings)
                  : current.settings?.showThreadsSection === true
              if (
                threadsListed &&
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
      } else {
        close()
      }
      return
    }
    if (item.contentType === 'terminal') {
      // Run the empty check only after deferred pin/process confirmations actually close the tab.
      closeTerminalTab(item.entityId, {
        reason: 'user',
        ...(opts?.skipRunningProcessConfirm ? { skipRunningProcessConfirm: true } : {}),
        ...(opts?.beforeClose ? { beforeClose: opts.beforeClose } : {}),
        ...(whenEmptied ? { onClosed: whenEmptied } : {})
      })
      return
    }
    if (item.contentType === 'browser') {
      const plan = closeWorkspaceBrowserTab(worktreeId, item.entityId, item.id)
      // Unwinding an unfinished create must preserve selection rather than count as emptying the workspace.
      if (!plan.closesLocally || plan.localCloseReason === 'cleanup') {
        return
      }
    } else if (item.contentType === 'simulator' || item.contentType === 'room') {
      closeUnifiedTab(item.id)
    } else {
      // Why: a custom editor frame may still hold edits the dirty check must see.
      runAfterEditorFramesFlush(useAppStore.getState(), [item.entityId], (deferred) => {
        // A rename during the flush keeps the tab id but moves its entity; act on the live one.
        const live = deferred
          ? (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
              (tab) => tab.id === item.id
            )
          : item
        if (!live || !isEditorTabContentType(live.contentType)) {
          return
        }
        if (
          closeEditorIfUnreferenced(live.entityId, item.id, whenEmptied, opts?.pinConfirmed) &&
          closeUnifiedTab(item.id, { pinConfirmed: opts?.pinConfirmed })
        ) {
          whenEmptied?.()
        }
      })
      return
    }
    whenEmptied?.()
  }

  return { closeItem }
}

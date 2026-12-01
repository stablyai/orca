import { toast } from 'sonner'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { floatingWorkspaceUnavailableReason } from '@/components/floating-terminal/workspace/floating-workspace-availability'
import {
  getFloatingWorkspacePanelAction,
  requestFloatingWorkspaceActivityReveal
} from '@/components/floating-terminal/workspace/floating-workspace-activity-reveal'
import { requestActivityTerminalLeafFocus } from '@/components/terminal-pane/input/focus/activity-terminal-focus-readiness'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { endSidebarListKeyboardNavigation } from '@/lib/text-input/focus/editable-focus-preservation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityThreadOpen } from './activity-thread-actions'

export function openFloatingActivityThread(
  thread: AgentPaneThread,
  { signal: attempt, composerSignal, release }: ActivityThreadOpen
): void {
  const unavailable = floatingWorkspaceUnavailableReason()
  if (unavailable) {
    toast.info(unavailable)
    return
  }
  const state = useAppStore.getState()
  const tabId = thread.tab.id
  const tabPresent = (): boolean => {
    const current = useAppStore.getState()
    return (
      current.unifiedTabsByWorktree[worktreeId]?.some(
        (tab) => tab.id === tabId && tab.contentType === 'agent-session'
      ) === true || current.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId) === true
    )
  }
  if (!state.settings || !tabPresent()) {
    return
  }
  const signal = AbortSignal.any([attempt, getFloatingWorkspacePanelAction()])
  const parsed = parsePaneKey(thread.paneKey)
  const leafId = parsed?.tabId === tabId ? parsed.leafId : null
  let isStructuredChat = false
  const onError = (error: unknown): void => {
    release()
    console.error('[activity] Could not open floating agent', error)
  }
  const requestReveal = (): void => {
    const current = useAppStore.getState()
    if (signal.aborted || current.settings?.floatingTerminalEnabled !== true || !tabPresent()) {
      return
    }
    requestFloatingWorkspaceActivityReveal({
      tabId,
      signal,
      onError,
      select: (focusSignal) => {
        if (!tabPresent()) {
          return false
        }
        isStructuredChat = activateStructuredAgentSessionTab({
          worktreeId,
          tabId,
          signal: focusSignal,
          deferComposerFocus: true
        })
        if (!isStructuredChat && !focusSignal.aborted) {
          const latest = useAppStore.getState()
          latest.setActiveTabType('terminal', worktreeId)
          if (!focusSignal.aborted) {
            latest.setActiveTabForWorktree(worktreeId, tabId)
          }
          if (!focusSignal.aborted) {
            const wrapper = latest.unifiedTabsByWorktree[worktreeId]?.find(
              (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
            )
            if (wrapper) {
              latest.activateTab(wrapper.id, { worktreeId })
            }
          }
        }
        return tabPresent()
      },
      deliver: (focusSignal) => {
        if (isStructuredChat) {
          captureNativeChatComposerFocusIntent(AbortSignal.any([focusSignal, composerSignal]), {
            floating: true
          }).request(tabId)
        } else {
          if (leafId) {
            endSidebarListKeyboardNavigation()
          }
          requestActivityTerminalLeafFocus({
            worktreeId,
            tabId,
            leafId,
            signal: focusSignal,
            flashFocusedPane: true,
            scrollToBottomIfOutputSinceLastView: true
          })
        }
      }
    })
  }
  if (state.settings.floatingTerminalEnabled === true) {
    requestReveal()
    return
  }
  if (state.floatingWorkspacePanelOpen) {
    state.setFloatingWorkspacePanelOpen(false)
  }
  if (!signal.aborted) {
    void state.updateSettings({ floatingTerminalEnabled: true }).then(requestReveal, onError)
  }
}

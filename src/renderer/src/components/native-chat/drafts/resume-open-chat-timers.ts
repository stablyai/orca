import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import {
  structuredChatTabBySessionId,
  structuredChatWorkspacesBySessionId
} from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  chatTimerStore,
  savedChatTimerAddresses
} from '@/lib/agent-session/messaging/structured-delivery/delayed-chat-storage'
import { restoreChatTimers } from '@/lib/agent-session/messaging/structured-delivery/delayed-chat-sends'

type Address = Awaited<ReturnType<typeof savedChatTimerAddresses>>[number]

function openChat({ profile, host, sessionId }: Address) {
  const state = useAppStore.getState()
  if (state.activeOrcaProfileId !== profile) {
    return null
  }
  const tabs = state.unifiedTabsByWorktree
  for (const workspace of structuredChatWorkspacesBySessionId(tabs, sessionId)) {
    const tab = structuredChatTabBySessionId(tabs, workspace, sessionId)
    if (tab?.contentType !== 'agent-session') {
      continue
    }
    const target = structuredAgentSessionTargetForTab(state, tab)
    if (target && (target.kind === 'local' ? null : target.environmentId) === host) {
      return target
    }
  }
  return null
}

// A saved address alone never authorizes a send. Wait for the matching tab to return.
export function resumeOpenChatTimers() {
  let stopped = false
  let unsubscribe: (() => void) | undefined
  if (typeof indexedDB !== 'undefined') {
    void savedChatTimerAddresses()
      .then((addresses) => {
        if (stopped || !addresses.length) {
          return
        }
        const pending = new Set(addresses)
        const resume = () => {
          for (const address of pending) {
            const target = openChat(address)
            if (!target) {
              continue
            }
            pending.delete(address)
            const { profile, sessionId } = address
            const current = () => !stopped && !!openChat(address)
            void restoreChatTimers(
              sessionId,
              target,
              chatTimerStore(profile, target, sessionId, current),
              current
            )
          }
          if (!pending.size) {
            unsubscribe?.()
          }
        }
        unsubscribe = subscribeAppStoreKeys(
          ['activeOrcaProfileId', 'unifiedTabsByWorktree'],
          resume
        )
        resume()
      })
      .catch(() => console.warn('Could not restore delayed chat messages at startup'))
  }
  return () => {
    stopped = true
    unsubscribe?.()
  }
}

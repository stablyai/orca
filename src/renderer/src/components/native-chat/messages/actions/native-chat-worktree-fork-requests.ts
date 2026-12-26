import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { NativeChatForkWindowPreset } from './fork-window/native-chat-fork-window-choices'
import type { NativeChatWorktreeForkOpening } from './use-native-chat-fork'

// Menus outside a chat's pane (tab bar, sidebar) ask it to open its own fork dialog.
// A pane that can't fork soon (host without the capability, chat not loaded) drops the request.
const REQUEST_TTL_MS = 10_000
const pendingTabIds = new Map<string, { expiresAt: number; mode: NativeChatForkWindowPreset }>()
const listeners = new Set<() => void>()
let version = 0

/** Lets mounted chat panes hear a request. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Opens the new-worktree fork dialog in this chat tab's pane once it is showing. */
export function requestNativeChatWorktreeFork(
  tabId: string,
  mode: NativeChatForkWindowPreset = 'worktree'
): void {
  pendingTabIds.set(tabId, { expiresAt: Date.now() + REQUEST_TTL_MS, mode })
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Hands this pane its pending request once it can fork; `openLatest` is absent until then.
 *  A chat that can't run a subagent says so rather than opening an ordinary fork in its place. */
export function useNativeChatWorktreeForkRequest(
  tabId: string,
  openLatest: ((mode?: NativeChatForkWindowPreset) => NativeChatWorktreeForkOpening) | undefined,
  subagentOffered: boolean
): void {
  const current = useSyncExternalStore(subscribe, () => version)
  useEffect(() => {
    const pending = pendingTabIds.get(tabId)
    if (!openLatest || pending === undefined) {
      return
    }
    pendingTabIds.delete(tabId)
    if (pending.expiresAt < Date.now()) {
      return
    }
    if (pending.mode === 'subagent' && !subagentOffered) {
      toast.message(
        translate(
          'components.native-chat.fork.subagent.unavailable',
          'This chat can’t fork as a background subagent.'
        )
      )
      return
    }
    const opening = openLatest(pending.mode)
    if (opening === 'nothing') {
      toast.message(
        translate('components.native-chat.fork.commandNothing', 'There’s no response to fork yet.')
      )
    } else if (opening === 'pending') {
      toast.message(
        translate(
          'components.native-chat.fork.alreadyForking',
          'This chat is already forking. Try again once it finishes.'
        )
      )
    }
  }, [current, openLatest, subagentOffered, tabId])
}

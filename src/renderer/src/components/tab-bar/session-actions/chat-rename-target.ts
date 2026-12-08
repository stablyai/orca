import type { MouseEvent } from 'react'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { sameStructuredRenameHost } from '@/runtime/native-chat/naming/structured-chat-rename-action'
import { resolveStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { findRenamableUnifiedTab } from '@/store/terminals/tabs/presentation/renamable-unified-tab'

export function captureChatRenameTarget(tab: Tab, returnFocus: Element | null) {
  const { owner, savedName } = resolveStructuredChatTabName(tab, useAppStore.getState())
  return { tab, owner, initialName: savedName ?? tab.label, returnFocus }
}

export type ChatRenameTarget = ReturnType<typeof captureChatRenameTarget>

export function submitChatRename(target: ChatRenameTarget, name: string): void {
  const { tab, owner, initialName } = target
  const title = name.trim()
  if (!title || title === initialName.trim()) {
    return
  }
  const state = useAppStore.getState()
  // A reused tab id must not send the edit to the replacement conversation or host.
  const current = findRenamableUnifiedTab(state.unifiedTabsByWorktree, tab.id)
  if (
    current?.contentType === 'agent-session' &&
    current.entityId === tab.entityId &&
    current.worktreeId === tab.worktreeId &&
    sameStructuredRenameHost(structuredAgentSessionOwnerForTab(state, current), owner) &&
    !isBotChatTab(current, state)
  ) {
    state.setTabCustomTitle(tab.id, title)
  }
}

export function isChatContextMenuPress(event: MouseEvent): boolean {
  return (
    event.button === 2 ||
    (event.button === 0 && event.ctrlKey && getShortcutPlatform() === 'darwin')
  )
}

import { useEffect, useRef, useState } from 'react'
import { CopyTabIdMenuItem } from '@/components/tab-bar/pane-actions/CopyTabIdMenuItem'
import { NativeChatCliForkMenuItems } from '@/components/tab-bar/session-actions/NativeChatCliForkMenuItems'
import { ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { resolveAgentRowMenuTab } from '../../workspace-actions/context-menu/agent-row-menu-target'
import type { SidebarThread } from '../thread-record'

/** What the menu offers for the tab a thread is open in; the same items as an agent row's menu on a card. */
export function OpenThreadMenuItems({
  thread,
  onClose
}: {
  thread: SidebarThread
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const [tab] = useState(() =>
    resolveAgentRowMenuTab(useAppStore.getState(), thread.worktree.id, thread)
  )
  if (!tab) {
    return null
  }
  return (
    <>
      <ContextMenuSeparator />
      <CopyTabIdMenuItem
        menuKind="context"
        reference={tab.reference}
        label={t('components.sidebar.agentRowMenu.copyId', 'Copy ID')}
      />
      {tab.localChat ? (
        <NativeChatCliForkMenuItems
          tab={tab.localChat.tab}
          nativeChat={tab.localChat.nativeChat}
          leadingSeparator={false}
          // A late completion must not close a menu opened since.
          onComplete={() => {
            if (live.current) {
              onClose()
            }
          }}
        />
      ) : null}
    </>
  )
}

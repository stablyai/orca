import { LinkedChatLayout } from './linked-chat-layout'
import { appStoreActions } from '@/store/actions'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { readLinkedChat, findLinkedChatSource } from '@/lib/agent-session/linked-chat-reference'
import {
  useWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { RetainedPaneHost } from '../../tab-group/retained-pane/RetainedPaneHost'
import { NativeChatSurfaceSlot } from '../pane/routing/NativeChatSurfaceHost'
import { isStructuredTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { shareIdOfSharedHostId } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'

export function LinkedChatPane({
  tab,
  isFocusedGroup,
  hasSplitGroups
}: {
  tab: Tab
  isFocusedGroup: boolean
  hasSplitGroups: boolean
}) {
  const t = useTranslate()
  const ref = useMemo(() => readLinkedChat(tab), [tab])
  const ownership = useWindowOwnershipSnapshot()
  const source = useAppStoreEntry('unifiedTabsByWorktree', ref?.source ?? null, (tabs) =>
    findLinkedChatSource(tabs, ref)
  )
  if (
    !ref ||
    !source ||
    !isStructuredTab(source) ||
    !source.agentSessionAgent ||
    shareIdOfSharedHostId(ref.owner) ||
    !isTabOwnedByThisWindow(ref.source, source.id, ref.owner, ownership)
  ) {
    return (
      <RetainedPaneHost
        worktreeId={tab.worktreeId}
        groupId={tab.groupId}
        isVisible
        onFocusOwningGroup={() => appStoreActions.focusGroup(tab.worktreeId, tab.groupId)}
      >
        <div className="m-auto p-4 text-sm text-muted-foreground">
          {t(
            'linkedChat.unavailable',
            'This chat is unavailable. Open it in its original workspace first.'
          )}
        </div>
      </RetainedPaneHost>
    )
  }
  // Position and focus follow the movable tab. Drafts, tools and messages use the original session.
  return (
    <LinkedChatLayout value={tab}>
      <NativeChatSurfaceSlot
        sourceGroupId={source.groupId}
        entry={{
          tab: {
            ...source,
            contentType: 'agent-session',
            agentSessionAgent: source.agentSessionAgent
          },
          owner: ref.owner,
          worktreeId: tab.worktreeId,
          groupId: tab.groupId,
          isActive: true,
          isFocusedGroup,
          hasSplitGroups,
          preparingHandoff: false,
          handoffId: null
        }}
      />
    </LinkedChatLayout>
  )
}

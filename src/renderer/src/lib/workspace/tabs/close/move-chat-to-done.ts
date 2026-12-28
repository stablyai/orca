import { useAppStore } from '@/store/index'
import {
  guardPinnedTabClose,
  resolvePinnedTabLabel
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { setStructuredAgentSessionDone } from '@/runtime/native-chat/requests/structured-agent-session-set-done'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { closeChatTab } from './chat-tab-close'
import { captureWorkspaceEmptiedReaction } from './workspace-emptied-reaction'

/** `declined`: the host keeps no Done mark for this chat. */
export type MoveChatToDoneOutcome = 'done' | 'cancelled' | 'declined' | 'failed'

/** Marks a chat Done on its host, then closes its tab, asking first as the tab's X does. */
export async function moveChatToDone(
  chat: { hostId: ExecutionHostId; worktreeId: string; sessionId: string },
  /** Threads keeps a Done of its own, so there the tab closes even where the host declines. */
  { closeWhenDeclined = false } = {}
): Promise<MoveChatToDoneOutcome> {
  const { hostId, worktreeId, sessionId } = chat
  let outcome: MoveChatToDoneOutcome = 'cancelled'
  const mark = async (): Promise<boolean> => {
    try {
      const marked = await setStructuredAgentSessionDone(hostId, sessionId, true)
      outcome = marked ? 'done' : 'declined'
      return marked || closeWhenDeclined
    } catch (error) {
      console.warn('Could not move the chat to Done', error)
      outcome = 'failed'
      return false
    }
  }
  const findTab = (): Tab | undefined => {
    const state = useAppStore.getState()
    return state.unifiedTabsByWorktree[worktreeId]?.find(
      (item) =>
        item.contentType === 'agent-session' &&
        item.entityId === sessionId &&
        structuredAgentSessionOwnerForTab(state, item) === hostId
    )
  }
  // Captured before the prompts, which take the focus it reads.
  const whenEmptied = captureWorkspaceEmptiedReaction(worktreeId)
  const asked = findTab()
  const agreed =
    !asked ||
    (await new Promise<boolean>((resolve) =>
      guardPinnedTabClose({
        isPinned: asked.isPinned === true,
        tabLabel: resolvePinnedTabLabel(useAppStore.getState(), worktreeId, asked.id),
        onClose: () => resolve(true),
        onCancel: () => resolve(false)
      })
    ))
  if (!agreed) {
    return outcome
  }
  // Looked up again, since it can close elsewhere while the pinned-tab prompt is up.
  const tab = findTab()
  if (!tab) {
    await mark()
    return outcome
  }
  // Marked before the tab goes, so the row never passes through the closed chats.
  await closeChatTab(worktreeId, tab, { whenEmptied, alwaysConfirmBusy: true, beforeClose: mark })
  return outcome
}

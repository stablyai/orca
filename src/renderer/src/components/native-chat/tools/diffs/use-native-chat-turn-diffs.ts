import { useContext, useEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { extractTurnDiffEditedFiles } from '../../../../../../shared/native-chat/tools/native-chat-session-edited-files'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatRowsInTranscriptOrder } from '../../subagents/native-chat-subagent-scope'
import {
  nativeChatTurnDiffs,
  type NativeChatTurnDiff
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatTurnRows } from '../../conversation/slots/use-native-chat-turn-membership'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'

const NO_TURN_DIFFS: ReadonlyMap<string, NativeChatTurnDiff> = new Map()

/** Count subagent edits in their owning turn; omit totals without a journal or for partially loaded turns. */
export function useNativeChatTurnDiffs(
  turns: NativeChatTurnRows | null,
  subagentRows: readonly NativeChatSubagentRow[]
): ReadonlyMap<string, NativeChatTurnDiff> {
  // Edits never live in reply text, so a reply that only streams leaves the totals as they were.
  const messages = turns ? (turns.structureMessages ?? turns.messages) : null
  const turnKeys = turns?.turnKeys
  const partialTurnKey = turns?.partialTurnKey
  const opener = useNativeChatFileOpen()
  // Key a file by the path its row opens, so a relative and an absolute spelling share one row and one deleted state.
  const fileKey = useMemo(() => {
    if (!opener) {
      return undefined
    }
    const resolved = new Map<string, string>()
    return (path: string): string => {
      let key = resolved.get(path)
      if (key === undefined) {
        key = opener.resolvePath(createNativeChatFileHref(path, 'literal')) ?? path
        resolved.set(path, key)
      }
      return key
    }
  }, [opener])
  return useMemo(() => {
    if (!messages || !turnKeys) {
      return NO_TURN_DIFFS
    }
    const merged = nativeChatRowsInTranscriptOrder(messages, turnKeys, subagentRows)
    return nativeChatTurnDiffs(merged.messages, merged.turnKeys, undefined, partialTurnKey, fileKey)
  }, [fileKey, messages, partialTurnKey, subagentRows, turnKeys])
}

/** Reuse rendered turn diffs to populate per-session edited files even on older remote hosts. */
export function useSyncTurnDiffEditedFiles(
  turnDiffs: ReadonlyMap<string, NativeChatTurnDiff>,
  journalItems: readonly AgentJournalRenderItem[] | undefined,
  enabled: boolean
): void {
  const viewTab = useContext(NativeChatViewTabContext)
  useEffect(() => {
    if (!enabled || !viewTab || turnDiffs.size === 0) {
      return
    }
    const tabs = useAppStore.getState().unifiedTabsByWorktree[viewTab.worktreeId] ?? []
    const tab = tabs.find((candidate) => candidate.id === viewTab.tabId)
    if (!tab || !isStructuredTab(tab)) {
      return
    }
    const editedAtByMessageId = new Map<string, number>()
    if (journalItems) {
      for (const item of journalItems) {
        editedAtByMessageId.set(item.itemId, item.observedAt)
      }
    }
    const files = extractTurnDiffEditedFiles(turnDiffs, editedAtByMessageId)
    if (files.length > 0) {
      appStoreActions.mergeStructuredChatTurnDiffEditedFiles(chatPaneKey(tab.entityId), files)
    }
  }, [enabled, journalItems, turnDiffs, viewTab])
}

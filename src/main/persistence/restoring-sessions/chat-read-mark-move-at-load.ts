import {
  CHAT_READ_MARK_FIELDS,
  indexLegacyChatReadMarks,
  moveChatReadMark,
  recordCanonicalChatReadMarkMatches,
  recordChatReadMarkMatch,
  type ChatReadMarkMatches,
  type ChatReadMarks
} from '../../../shared/agent-session/view/chat-read-mark-move'
import {
  capPaneKeyTimestampRecord,
  readPaneKeyTimestampRecord
} from '../../../shared/agent-session/view/pane-key-timestamp-record'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  rewriteEveryPersonsActivityMarks,
  type PersonActivityMarks
} from '../../../shared/agent-status/activity-marks/every-person-activity-marks'

export function moveChatReadMarksAtLoad(state: PersistedState): PersistedState {
  // Read only once some person's marks need a saved tab, so a profile already moved skips the walk.
  let sessions: (WorkspaceSessionState | undefined)[] | undefined
  const savedSessions = () =>
    (sessions ??= [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})])
  // Every person's marks move with their chats: the owner's and each teammate's own.
  const ui = rewriteEveryPersonsActivityMarks(state.ui, (marks) =>
    moveChatReadMarksOf(marks, savedSessions)
  )
  return ui === state.ui ? state : { ...state, ui }
}

function moveChatReadMarksOf(
  marks: PersonActivityMarks,
  savedSessions: () => readonly (WorkspaceSessionState | undefined)[]
): PersonActivityMarks {
  const index = indexLegacyChatReadMarks(marks)
  if (index.size === 0) {
    return marks
  }

  const matches: ChatReadMarkMatches = new Map()
  const openChatPaneKeys: Record<string, number> = {}
  recordCanonicalChatReadMarkMatches(index, matches, marks)
  for (const session of savedSessions()) {
    for (const tabs of Object.values(session?.unifiedTabs ?? {})) {
      for (const tab of tabs) {
        if (tab.contentType === 'agent-session') {
          recordChatReadMarkMatch(index, matches, tab.entityId)
          openChatPaneKeys[chatPaneKey(tab.entityId)] = 1
        }
      }
    }
  }

  const moved: Partial<ChatReadMarks> = {}
  let changed = false
  for (const field of CHAT_READ_MARK_FIELDS) {
    const source = marks[field]
    let record: Record<string, number> | undefined
    for (const [leaf, key] of matches) {
      const aliases = index.get(leaf)?.[field]
      if (key && aliases && source) {
        record ??= readPaneKeyTimestampRecord(source)
        changed = moveChatReadMark(record, key, aliases) || changed
      }
    }
    if (record) {
      moved[field] = record
    }
  }
  if (!changed) {
    return marks
  }
  const next = { ...marks }
  for (const field of CHAT_READ_MARK_FIELDS) {
    next[field] = capPaneKeyTimestampRecord(
      moved[field] ?? readPaneKeyTimestampRecord(marks[field]),
      openChatPaneKeys
    )
  }
  return next
}

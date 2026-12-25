import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

type ThreadList = {
  profile: string | null
  records: ReadonlyMap<string, { chat: string | null; workspace: string; host: ExecutionHostId }>
}

// Reuse the mounted sidebar's live index, including Done, without loading Threads on startup.
const lists = new Set<ThreadList>()

export function registerThreadChats(list: ThreadList) {
  lists.add(list)
  return () => {
    lists.delete(list)
  }
}

export function isListedThreadChat(profile: string | null, tab: Tab, host: ExecutionHostId | null) {
  for (const list of lists) {
    if (list.profile === profile) {
      const row = list.records.get(chatPaneKey(tab.entityId))
      if (row?.chat === tab.entityId && row.workspace === tab.worktreeId && row.host === host) {
        return true
      }
    }
  }
  return false
}

// A Codex preview may only navigate children recorded in this dispatch's journal turn.

import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentStartItem } from '../../../../../../shared/native-chat/transcript/messages/structured-agent-start-projection'
import { projectNativeChatTranscript } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { subagentItemBlock } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { nativeChatSubagentEntries } from '../../subagents/native-chat-subagent-scope'

export function codexWorkerSubagentTranscript(
  turnItems: readonly AgentJournalRenderItem[],
  dispatchId: string
) {
  const rosterParents = new Map<string, string>()
  const projected = turnItems.flatMap((item) => {
    const message = projectStructuredAgentStartItem(item)
    if (!message) {
      return []
    }
    const block = subagentItemBlock(message)
    if (!block) {
      return [message]
    }
    // A roster row describes the child but belongs to the spawner's transcript.
    rosterParents.set(block.id, block.parentId ?? dispatchId)
    return [{ ...message, agentId: block.parentId }]
  })
  const { conversation, subagentRows } = projectNativeChatTranscript(projected)
  const entries = nativeChatSubagentEntries(conversation, subagentRows)
  const ids = new Set([...entries.keys(), ...subagentRows.keys()])
  const parents = new Map(
    Array.from(ids, (id) => {
      const parent = rosterParents.get(id) ?? subagentRows.get(id)?.[0]?.message.parentAgentId
      return [id, parent && parent !== id && ids.has(parent) ? parent : dispatchId]
    })
  )
  return { conversation, subagentRows, entries, parents }
}

export function codexWorkerChildPath(
  agentId: string,
  dispatchId: string,
  parents: ReadonlyMap<string, string>
): string[] {
  const path: string[] = []
  const visited = new Set<string>()
  for (let id: string | undefined = agentId; id && id !== dispatchId; id = parents.get(id)) {
    if (visited.has(id)) {
      break
    }
    visited.add(id)
    path.unshift(id)
  }
  return path
}

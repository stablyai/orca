import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { projectNativeChatTranscript } from '../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatSubagentEnding } from './native-chat-subagent-ending'

// Pi background runs have no child transcript in the parent journal: their progress rows are the
// child's steps. They must land in the child's view, not the parent's, so it never reads "No steps yet".
it('shows a background child status row as that child step, outside the parent conversation', () => {
  const items: AgentJournalRenderItem[] = [
    {
      itemId: 'parent-reply',
      sequence: 1,
      revision: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Started it.' }] }
    },
    {
      itemId: 'pi-subagent-progress:run-1:step-0',
      sequence: 2,
      revision: 4,
      observedAt: 2,
      agentId: 'run-1',
      producerKind: 'agent',
      providerParentRef: 'call_spawn',
      turnScope: { kind: 'thread' },
      body: { kind: 'status', text: 'Running bash · 4 turns · 4 tool calls' }
    }
  ]
  const { conversation, subagentRows } = projectNativeChatTranscript(
    projectStructuredItemsToNativeChat(items)
  )

  expect(JSON.stringify(conversation)).not.toContain('Running bash')
  const rows = subagentRows.get('run-1') ?? []
  expect(rows.map((row) => row.message.blocks)).toEqual([
    [expect.objectContaining({ type: 'text', text: 'Running bash · 4 turns · 4 tool calls' })]
  ])
  expect(
    nativeChatSubagentEnding({
      entry: { id: 'run-1', label: 'delegate', state: 'working' },
      handoff: null,
      rows: rows.map((row) => row.message),
      history: 'landed'
    })
  ).toBeNull()
})

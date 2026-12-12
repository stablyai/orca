import { expect, it } from 'vitest'
import { historySourceItem } from '../../history/journal-views/codex-history-item-values'
import { projectCodexHistoryItem } from '../../history/journal-views/codex-history-projection'
import { codexJournalItem } from './codex-structured-item-translation'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const envelope = [
  '<codex_delegation>',
  '  <source_thread_id>5b67ecb0-de30-40f2-9cbf-88512268266e</source_thread_id>',
  '  <input>Review the parser for &lt; and &amp;lt;.',
  'Report the cases.</input>',
  '</codex_delegation>'
].join('\n')
const item = {
  type: 'functionCallOutput',
  id: 'delegation-1',
  namespace: 'codex_tui',
  name: 'create_thread',
  output: envelope
}

function chat(body: AgentJournalItemBody | null) {
  return projectStructuredItemsToNativeChat(
    body ? [{ itemId: 'result', body, revision: 1, sequence: 1, observedAt: 0 }] : []
  )
}

it('shows the prompt of an incoming Codex delegation without making it a user message', () => {
  const message = chat(codexJournalItem(item).body)[0]
  expect(message).toMatchObject({
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: 'Task delegated from Codex thread 5b67ecb0-de30-40f2-9cbf-88512268266e.\n\nReview the parser for < and &lt;.\nReport the cases.'
      }
    ]
  })
})

it('retains delegated follow-ups when importing Codex App Server history', () => {
  const source = historySourceItem({
    ...item,
    namespace: 'codex_app',
    name: 'send_message_to_thread',
    output: [{ type: 'input_text', text: envelope }]
  })
  expect(source && chat(projectCodexHistoryItem(source))[0]?.blocks[0]).toMatchObject({
    text: expect.stringContaining('Report the cases.')
  })
})

it('does not turn unrelated or malformed function results into delegations', () => {
  expect(historySourceItem({ ...item, namespace: 'other' })).toBeNull()
  expect(historySourceItem({ ...item, name: 'read_thread' })).toBeNull()
  expect(historySourceItem({ ...item, output: envelope.replace('</input>', '') })).toBeNull()
})

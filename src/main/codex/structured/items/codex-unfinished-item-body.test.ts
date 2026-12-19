import { expect, it } from 'vitest'
import { interruptedCodexItemBody } from './codex-unfinished-item-body'
import { projectCodexHistoryItem } from '../../history/journal-views/codex-history-projection'
import { isAdmissibleAgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import { structuredAgentSessionToolCallBlock } from '../../../../shared/agent-session/view/messages/structured-agent-session-tool-call-block'

it('keeps a cancelled app out of legacy row-only dispatch after journal replay', () => {
  const item = {
    type: 'mcpToolCall',
    id: 'row',
    server: 's',
    tool: 'tool',
    arguments: {},
    status: 'inProgress'
  }
  const body = interruptedCodexItemBody(
    {
      threadId: 'thread',
      turnId: 'turn',
      identity: { provider: 'orca', clientMessageId: 'row' },
      item,
      appPreview: {
        current: () => ({
          server: 's',
          tool: 'tool',
          resourceUri: 'ui://app',
          viewId: 'view',
          snapshotPath: 'snapshot',
          documentPath: 'document',
          previewState: 'running'
        }),
        forget: () => {}
      }
    },
    { snapshot: () => null }
  )
  if (body?.kind !== 'tool-call') {
    throw new Error('Missing tool row')
  }
  const saved = projectCodexHistoryItem(item, {
    itemId: 'row',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body
  })
  for (const row of [body, saved]) {
    const stored: unknown = JSON.parse(JSON.stringify(row))
    expect(stored).not.toHaveProperty('mcpApp')
    if (!isAdmissibleAgentJournalItemBody(stored) || stored.kind !== 'tool-call') {
      throw new Error('Missing stored tool row')
    }
    expect(structuredAgentSessionToolCallBlock(stored, 'row').mcpApp).toEqual({
      server: 's',
      tool: 'tool',
      resourceUri: 'ui://app',
      itemId: 'row',
      viewId: 'view',
      cancelled: true,
      revision: expect.any(String)
    })
  }
})

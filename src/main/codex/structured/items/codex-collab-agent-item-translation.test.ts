import { describe, expect, it } from 'vitest'
import { codexCollabAgentToolCallBody } from './codex-collab-agent-item-translation'
import type { CodexThreadItem } from './codex-thread-item-identity'

function collabItem(
  tool: string,
  status: string,
  extra: Partial<CodexThreadItem> = {}
): CodexThreadItem {
  return {
    type: 'collabAgentToolCall',
    id: `${tool}-${status}`,
    tool,
    status,
    receiverThreadIds: ['helper-1'],
    ...extra
  }
}

describe('codexCollabAgentToolCallBody', () => {
  it('reports failure or interruption instead of success text for failed collab calls', () => {
    expect(codexCollabAgentToolCallBody(collabItem('sendInput', 'failed'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Failed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('sendInput', 'interrupted'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Interrupted' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('closeAgent', 'failed'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Failed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('closeAgent', 'interrupted'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Interrupted' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('spawnAgent', 'failed'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Agent spawn failed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('spawnAgent', 'interrupted'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Interrupted' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('wait', 'failed'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Failed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('wait', 'interrupted'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Interrupted' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('resumeAgent', 'interrupted'))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      output: { head: 'Interrupted' }
    })
  })

  it('preserves completed action summaries and helper state reports', () => {
    expect(codexCollabAgentToolCallBody(collabItem('spawnAgent', 'completed'))).toMatchObject({
      state: 'completed',
      output: { head: 'Spawned' }
    })
    expect(
      codexCollabAgentToolCallBody(collabItem('spawnAgent', 'completed', { receiverThreadIds: [] }))
    ).toMatchObject({
      state: 'completed',
      output: { head: 'Agent spawn failed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('sendInput', 'completed'))).toMatchObject({
      state: 'completed',
      output: { head: 'Sent input' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('closeAgent', 'completed'))).toMatchObject({
      state: 'completed',
      output: { head: 'Closed' }
    })
    expect(codexCollabAgentToolCallBody(collabItem('wait', 'completed'))).toMatchObject({
      state: 'completed',
      output: { head: 'Finished waiting' }
    })
    expect(
      codexCollabAgentToolCallBody(
        collabItem('wait', 'failed', {
          agentsStates: { 'helper-1': { status: 'errored', message: 'boom' } }
        })
      )
    ).toMatchObject({
      state: 'failed',
      output: { head: 'Error - boom' }
    })
    expect(
      codexCollabAgentToolCallBody(
        collabItem('resumeAgent', 'failed', {
          agentsStates: { 'helper-1': { status: 'notFound' } }
        })
      )
    ).toMatchObject({
      state: 'failed',
      output: { head: 'Not found' }
    })
  })
})

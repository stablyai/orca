import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { projectNativeChatTranscriptMessages } from '../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

it('keeps one Pi entry for catch-up when reasoning surrounds a tool call', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pi-reasoning-'))
  try {
    const filePath = join(directory, 'session.jsonl')
    const entries = [
      { type: 'session', version: 3 },
      {
        type: 'message',
        id: '4751f5a6',
        parentId: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Inspect the local changelog.' },
            { type: 'text', text: 'The release is ready.' },
            { type: 'thinking', thinking: 'Confirm that the tests passed.' },
            { type: 'toolCall', name: 'read', id: 'run', arguments: {} },
            { type: 'thinking', thinking: 'Check for failures.' }
          ]
        }
      },
      {
        type: 'message',
        id: '73cc1d83',
        parentId: '4751f5a6',
        message: {
          role: 'toolResult',
          toolCallId: 'run',
          content: [{ type: 'text', text: 'Passed' }]
        }
      }
    ]
    await writeFile(filePath, entries.map((entry) => JSON.stringify(entry)).join('\n'))
    const result = await prepareLegacyTranscriptImport({
      agent: 'pi',
      sessionId: 'session',
      options: { filePath }
    })
    if (!result.ok) {
      throw new Error(result.error)
    }
    const items = result.items.map(({ identity, body }, index) => ({
      itemId: agentJournalItemKey(identity),
      body,
      revision: 1,
      sequence: index + 1,
      observedAt: 1
    }))
    expect(items.map((item) => item.itemId)).toEqual([
      'legacy:pi:session:4751f5a6',
      'legacy:pi:session:73cc1d83'
    ])
    const rows = projectNativeChatTranscriptMessages(projectStructuredItemsToNativeChat(items))
    expect(rows).toMatchObject([
      { role: 'reasoning', state: 'completed', blocks: [{ text: 'Inspect the local changelog.' }] },
      {
        role: 'assistant',
        id: 'legacy:pi:session:4751f5a6',
        blocks: [{ text: 'The release is ready.' }]
      },
      {
        role: 'reasoning',
        state: 'completed',
        blocks: [{ text: 'Confirm that the tests passed.' }]
      },
      {
        role: 'assistant',
        blocks: [
          { type: 'tool-call', callId: 'run' },
          { type: 'tool-result', callId: 'run', output: 'Passed' }
        ]
      },
      { role: 'reasoning', state: 'completed', blocks: [{ text: 'Check for failures.' }] }
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

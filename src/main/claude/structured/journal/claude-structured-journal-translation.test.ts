import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { itemBlocks } from '../../../../shared/agent-session/view/structured-agent-session-item-blocks'
import { buildEditCards } from '../../../../shared/native-chat/tools/native-chat-edit-cards'
import { storedItem } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import {
  storageVerdict,
  strictStorage
} from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-strict'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

describe('createClaudeJournalTranslator disposal', () => {
  it('clears taskInvocations when the standalone translator is disposed', () => {
    const translator = createClaudeJournalTranslator({
      sink: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {}
      }
    })

    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'live-task',
      tool_use_id: 'run-live',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      status: 'completed'
    })

    expect(translator.taskInvocations.get('live-task')).toBeDefined()
    expect(translator.taskInvocations.get('done-task')).toBeDefined()

    translator.dispose()

    expect(translator.taskInvocations.get('live-task')).toBeUndefined()
    expect(translator.taskInvocations.get('live-task', 'run-live')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task', 'run-done')).toBeUndefined()
  })
})

it("journals Claude's own diff for a Write over an existing file, and the edit card shows it", () => {
  const written: AgentJournalItemBody[] = []
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (_identity, body) => {
        written.push(body)
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const file_path = '/repo/a.txt'
  const content = 'line 1\nline 2\nline 3\nline 4\nline five\nline 5b\nline 6\n'
  const frame = { session_id: 'session', parent_tool_use_id: null }
  for (const message of [
    {
      ...frame,
      type: 'assistant',
      uuid: 'call',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'write', name: 'Write', input: { file_path, content } }]
      }
    },
    {
      ...frame,
      type: 'user',
      uuid: 'result',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'write', content: 'The file was updated.' }]
      },
      tool_use_result: {
        type: 'update',
        filePath: file_path,
        content,
        structuredPatch: [
          {
            oldStart: 4,
            oldLines: 3,
            newStart: 4,
            newLines: 4,
            lines: [' line 4', '-line 5', '+line five', '+line 5b', ' line 6']
          }
        ]
      }
    }
  ]) {
    translator.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
  }
  translator.dispose()

  const body = written.findLast((row) => row.kind === 'tool-call')
  if (!body) {
    throw new Error('The Write was not journaled')
  }
  const item = { itemId: 'write', revision: 1, sequence: 1, observedAt: 1_000, body }
  expect(storageVerdict(strictStorage(storedItem), item)).toBe('stored')
  const [card] = buildEditCards(itemBlocks(item)?.blocks ?? []).editCards.values()
  expect(card?.files).toMatchObject([{ path: '/repo/a.txt', added: 2, removed: 1 }])
  expect(card?.files[0]?.lines.map((line) => [line.oldLineNumber, line.newLineNumber])).toEqual([
    [4, 4],
    [5, null],
    [null, 5],
    [null, 6],
    [6, 7]
  ])
})

import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { itemBlocks } from '../../../../shared/agent-session/view/structured-agent-session-item-blocks'
import { buildEditCards } from '../../../../shared/native-chat/tools/native-chat-edit-cards'
import { storedItem } from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import {
  storageVerdict,
  strictStorage
} from '../../../native-chat/agent-session-journal/durable-rows/journal-storage-strict'
import {
  BOUNDED_FRAME_ROW_BYTES,
  boundedFrameItem
} from '../../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { agentJournalItemForWire } from '../../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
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

/** The saved item of one call on /repo/a.txt whose result carries `structuredPatch`. */
function journaledEdit(
  name: string,
  given: Record<string, unknown>,
  structuredPatch: unknown
): AgentJournalRenderItem {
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
  const input = { file_path: '/repo/a.txt', ...given }
  const frame = { session_id: 'session', parent_tool_use_id: null }
  for (const message of [
    {
      ...frame,
      type: 'assistant',
      uuid: 'call',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'edit', name, input }]
      }
    },
    {
      ...frame,
      type: 'user',
      uuid: 'result',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'The file was updated.' }]
      },
      tool_use_result: { filePath: input.file_path, structuredPatch }
    }
  ]) {
    translator.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
  }
  translator.dispose()
  const body = written.findLast((row) => row.kind === 'tool-call')
  if (!body) {
    throw new Error('The edit was not journaled')
  }
  return { itemId: 'edit', revision: 1, sequence: 1, observedAt: 1_000, body }
}

function editCardFile(item: AgentJournalRenderItem) {
  const [card] = buildEditCards(itemBlocks(item)?.blocks ?? []).editCards.values()
  return card?.files[0]
}

it("journals Claude's own diff for a Write over an existing file, and the edit card shows it", () => {
  const content = 'line 1\nline 2\nline 3\nline 4\nline five\nline 5b\nline 6\n'
  const item = journaledEdit('Write', { content }, [
    {
      oldStart: 4,
      oldLines: 3,
      newStart: 4,
      newLines: 4,
      lines: [' line 4', '-line 5', '+line five', '+line 5b', ' line 6']
    }
  ])
  expect(storageVerdict(strictStorage(storedItem), item)).toBe('stored')
  const file = editCardFile(item)
  expect(file).toMatchObject({ path: '/repo/a.txt', added: 2, removed: 1, truncated: false })
  expect(file?.lines.map((line) => [line.oldLineNumber, line.newLineNumber])).toEqual([
    [4, 4],
    [5, null],
    [null, 5],
    [null, 6],
    [6, 7]
  ])
})

it('keeps a huge diff small enough for a phone row, with whole lines and the true counts', () => {
  const row = (side: string, index: number) => `${side} ${index} ${'x'.repeat(100)}`
  const indexes = Array.from({ length: 1_500 }, (_, index) => index)
  const lines = indexes.flatMap((index) => [`-${row('old', index)}`, `+${row('new', index)}`])
  const content = indexes.map((index) => row('new', index)).join('\n')
  const item = journaledEdit('Write', { content }, [
    { oldStart: 1, oldLines: 1_500, newStart: 1, newLines: 1_500, lines }
  ])
  expect(storageVerdict(strictStorage(storedItem), item)).toBe('stored')
  const phone = boundedFrameItem(agentJournalItemForWire(item))
  expect(phone.bytes).toBeLessThanOrEqual(BOUNDED_FRAME_ROW_BYTES)
  const file = editCardFile(phone.item)
  expect(file).toMatchObject({ added: 1_500, removed: 1_500, truncated: true })
  const shown = file?.lines.map((line) => `${line.kind === 'del' ? '-' : '+'}${line.text}`) ?? []
  expect(shown.length).toBeGreaterThan(200)
  expect(shown).toEqual(lines.slice(0, shown.length))
})

it('never lets the saved diff show less than the call itself does', () => {
  const hunk = { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2 }
  const lines = [` ${'x'.repeat(60_000)}`, '-before', '+after']
  const written = editCardFile(
    journaledEdit('Write', { content: `${'x'.repeat(60_000)}\nafter\n` }, [{ ...hunk, lines }])
  )
  expect(written).toMatchObject({ added: 1, removed: 1, truncated: true })
  expect(written?.lines.map((line) => line.text.length)).toEqual([2_000, 6, 5])

  const side = (word: string) =>
    Array.from({ length: 900 }, (_, index) => `${word} number ${index}`)
  const [before, after] = [side('before'), side('after')]
  const edited = editCardFile(
    journaledEdit('Edit', { old_string: before.join('\n'), new_string: after.join('\n') }, [
      { ...hunk, lines: [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)] }
    ])
  )
  expect(edited).toMatchObject({ added: 900, removed: 900, truncated: false })
})

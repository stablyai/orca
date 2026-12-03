import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'
import * as claudeTranslation from '../structured/journal/claude-structured-item-translation'
import * as claudeItemReader from './claude-transcript-item-reader'
import * as claudePrompt from './claude-transcript-prompt'
import {
  readClaudeTranscriptTail,
  readClaudeTranscriptTailFromSavedMessage
} from './claude-transcript-tail'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const row = (uuid: string, parentUuid: string | null, type: string, messageId?: string) => ({
  type,
  uuid,
  parentUuid,
  sessionId: 's',
  message: { ...(messageId ? { id: messageId } : {}), role: type, content: [] }
})

async function transcript(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-tail-'))
  roots.push(root)
  const path = join(root, 's.jsonl')
  const rows = [
    row('prompt', null, 'user'),
    row('block-0', 'prompt', 'assistant', 'msg_1'),
    row('block-1', 'block-0', 'assistant', 'msg_1'),
    row('result', 'block-1', 'user')
  ]
  await writeFile(path, `${rows.map((each) => JSON.stringify(each)).join('\n')}\n`)
  return path
}

// A streamed block saved mid-message may hold only its start: its whole message is read again, so
// the finished text replaces the partial one instead of being skipped as already saved.
it('reads a possibly partial saved message again, from its first row', async () => {
  const filePath = await transcript()
  const tail = await readClaudeTranscriptTail({
    filePath,
    leafUuid: '',
    throughMessage: 'msg_1',
    check: () => {}
  })
  expect(tail?.rows.map((each) => each.uuid)).toEqual(['block-0', 'block-1', 'result'])
  const afterRow = await readClaudeTranscriptTail({
    filePath,
    leafUuid: 'block-0',
    check: () => {}
  })
  expect(afterRow?.rows.map((each) => each.uuid)).toEqual(['block-1', 'result'])
})

it('probes saved root message ids without building tool-result or prompt payloads and stops at the probe cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-tail-probe-'))
  roots.push(root)
  const filePath = join(root, 's.jsonl')
  const rows = [
    {
      type: 'user',
      uuid: 'prompt-1',
      parentUuid: null,
      sessionId: 's',
      message: { role: 'user', content: 'Say hi' }
    },
    {
      type: 'assistant',
      uuid: 'a-stream-0',
      parentUuid: 'prompt-1',
      sessionId: 's',
      message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'part 0' }] }
    },
    {
      type: 'assistant',
      uuid: 'a-stream-1',
      parentUuid: 'a-stream-0',
      sessionId: 's',
      message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'part 1' }] }
    },
    {
      type: 'user',
      uuid: 'tool-res-1',
      parentUuid: 'a-stream-1',
      sessionId: 's',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu-1',
            content: [{ type: 'text', text: 'x'.repeat(32_768) }]
          }
        ]
      }
    },
    {
      type: 'assistant',
      uuid: 'a-think',
      parentUuid: 'tool-res-1',
      sessionId: 's',
      message: {
        id: 'msg_2',
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'y'.repeat(16_384) }]
      }
    },
    {
      type: 'attachment',
      uuid: 'att-row',
      parentUuid: 'a-think',
      sessionId: 's',
      attachment: {
        type: 'queued_command',
        commandMode: 'prompt',
        origin: { kind: 'human' },
        source_uuid: 'queued-1',
        prompt: 'follow up'
      }
    },
    {
      type: 'assistant',
      uuid: 'a-final',
      parentUuid: 'att-row',
      sessionId: 's',
      message: { id: 'msg_3', role: 'assistant', content: [{ type: 'text', text: 'done' }] }
    }
  ]
  await writeFile(filePath, `${rows.map((each) => JSON.stringify(each)).join('\n')}\n`)

  const itemKeysSpy = vi.spyOn(claudeItemReader, 'claudeTranscriptItemKeys')
  const toolResultsSpy = vi.spyOn(claudeTranslation, 'claudeToolResults')
  const promptSpy = vi.spyOn(claudePrompt, 'claudeTranscriptPrompt')
  const stringifySpy = vi.spyOn(JSON, 'stringify')

  const streamedKey = agentJournalItemKey({
    provider: 'claude',
    sessionId: 's',
    uuid: claudeSourceBlockId('msg_1', 0)
  })
  const probed: string[] = []
  const { tail } = await readClaudeTranscriptTailFromSavedMessage({
    filePath,
    providerSessionId: 's',
    includeLeaf: true,
    check: () => {},
    readSavedMessageId: async (itemIds) => {
      probed.push(...itemIds)
      return itemIds.find((id) => id === streamedKey)
    }
  })

  expect(itemKeysSpy).not.toHaveBeenCalled()
  expect(toolResultsSpy).not.toHaveBeenCalled()
  expect(promptSpy).not.toHaveBeenCalled()
  expect(stringifySpy).not.toHaveBeenCalled()
  expect(probed).toEqual([
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'block:msg_3:0' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'a-final' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'queued-1' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'block:msg_2:0' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'block:msg_1:1' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'a-stream-1' }),
    streamedKey,
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'a-stream-0' }),
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'prompt-1' })
  ])
  expect(tail?.rows.map((each) => each.uuid)).toEqual([
    'a-stream-0',
    'a-stream-1',
    'tool-res-1',
    'a-think',
    'att-row',
    'a-final'
  ])

  const capped: string[] = []
  const { tail: cappedTail } = await readClaudeTranscriptTailFromSavedMessage({
    filePath,
    providerSessionId: 's',
    includeLeaf: true,
    maxProbes: 1,
    check: () => {},
    readSavedMessageId: async (itemIds) => {
      capped.push(...itemIds)
      return undefined
    }
  })
  expect(cappedTail).toBeNull()
  expect(capped).toEqual([
    agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'block:msg_3:0' })
  ])
})

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readClaudeTranscriptTail } from './claude-transcript-tail'

const roots: string[] = []
afterEach(async () => {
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

// If a gateway reuses `throughMessage` across steps, stopping at the newest occurrence drops every
// intermediate step; signal reuse + leaf absence so catch-up recovers from the first prompt.
it('rejects a reused throughMessage instead of stopping at the newest reply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-tail-reused-'))
  roots.push(root)
  const filePath = join(root, 's.jsonl')
  const rows = [
    row('prompt', null, 'user'),
    row('step-1', 'prompt', 'assistant', 'msg_gw'),
    row('tool-result', 'step-1', 'user'),
    row('step-2', 'tool-result', 'assistant', 'msg_gw')
  ]
  await writeFile(filePath, `${rows.map((each) => JSON.stringify(each)).join('\n')}\n`)
  const reused: string[] = []
  let absent = false
  const tail = await readClaudeTranscriptTail({
    filePath,
    leafUuid: 'block:msg_gw:0',
    throughMessage: 'msg_gw',
    check: () => {},
    onReusedThrough: (id) => reused.push(id),
    onLeafAbsent: () => {
      absent = true
    }
  })
  expect(tail).toBeNull()
  expect(reused).toEqual(['msg_gw'])
  expect(absent).toBe(true)
})

// Metadata between blocks of one message must not split the message or falsely prove reuse.
it('keeps blocks of one message together across intervening metadata rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-tail-meta-'))
  roots.push(root)
  const filePath = join(root, 's.jsonl')
  const rows = [
    row('prompt', null, 'user'),
    row('block-0', 'prompt', 'assistant', 'msg_1'),
    { type: 'file-history-snapshot', uuid: 'snap-1', messageId: 'block-0' },
    row('block-1', 'block-0', 'assistant', 'msg_1')
  ]
  await writeFile(filePath, `${rows.map((each) => JSON.stringify(each)).join('\n')}\n`)
  const reused: string[] = []
  const tail = await readClaudeTranscriptTail({
    filePath,
    leafUuid: 'block:msg_1:0',
    throughMessage: 'msg_1',
    check: () => {},
    onReusedThrough: (id) => reused.push(id)
  })
  expect(reused).toEqual([])
  expect(tail?.rows.map((each) => each.uuid)).toEqual(['block-0', 'block-1'])
})

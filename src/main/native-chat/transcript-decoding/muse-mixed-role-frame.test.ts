import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readForwardLocalWorkerTranscriptPage } from '../../runtime/orchestration/workers/transcripts/worker-transcript-local-read'
import { readWorkerTranscript } from '../../runtime/orchestration/workers/transcripts/worker-transcript-read'
import { MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES } from '../../runtime/orchestration/workers/transcripts/worker-transcript-payload'
import { compareNativeChatTranscriptMessages } from '../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { decodeJsonlReplacementItems } from '../agent-session-journal/history-import/journal-jsonl-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../agent-session-journal/history-import/journal-transcript-import-limits'
import { readNativeChatTranscriptTailFile } from '../transcript-tail-reader'
import {
  createIncrementalTranscriptState,
  readIncrementalTranscriptMessages
} from '../transcript-watching/transcript-incremental-reader'
import { decodeTranscriptStream } from '../transcript-streaming/transcript-stream-lines'
import { decodeMuseTranscriptLine } from './transcript-line-decoders-muse'

const AT = 1793949171954000
const assistant = (id: string, text: string) =>
  JSON.stringify({
    id,
    recorded_at: AT,
    payload_type: 'runtime.session',
    payload: { kind: 'run', event: { kind: 'assistant_message_committed', text } }
  })
const toolCall = (id: string, args: unknown) =>
  JSON.stringify({
    id,
    recorded_at: AT,
    payload_type: 'runtime.session',
    payload: {
      kind: 'run',
      event: {
        kind: 'assistant_tool_calls_committed',
        tool_calls: [{ call_id: `c-${id}`, name: 'bash', args: JSON.stringify(args) }]
      }
    }
  })
const responseBytes = (messages: readonly unknown[]) =>
  messages.reduce<number>((sum, m) => sum + Buffer.byteLength(JSON.stringify(m), 'utf8') + 1, 2)
const userRecord = (id: string, text: string) =>
  JSON.stringify({
    id,
    recorded_at: AT,
    payload_type: 'runtime.user_intent.accepted',
    payload: { refill_blocks: [{ text }] }
  })
const frame = (...children: string[]) =>
  JSON.stringify({
    retained_frame: 'x',
    children: children.map((record_json) => ({ record_json }))
  })

const LINES = [
  userRecord('u0', 'first'),
  frame(assistant('a1', 'one'), userRecord('u1', 'second'), assistant('a2', 'two')),
  assistant('a3', 'three')
]
const ROLES = ['user', 'assistant', 'user', 'assistant', 'assistant']

describe('Muse retained frames with mixed-role children', () => {
  let dir: string
  let file: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'muse-frame-'))
    file = join(dir, 'session.jsonl')
    await writeFile(file, `${LINES.join('\n')}\n`)
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('tail read returns every child in order and never splits a frame across pages', async () => {
    const all = await readNativeChatTranscriptTailFile(file, 50, decodeMuseTranscriptLine)
    expect(all.messages.map((m) => m.role)).toEqual(ROLES)
    expect(all.messages.map((m) => m.id)).toEqual(['u0', 'a1', 'u1', 'a2', 'a3'])

    const page = await readNativeChatTranscriptTailFile(file, 2, decodeMuseTranscriptLine)
    expect(page.messages.map((m) => m.id)).toEqual(['a1', 'u1', 'a2', 'a3'])
    expect(page.hasMore).toBe(true)
    const earlier = await readNativeChatTranscriptTailFile(
      file,
      50,
      decodeMuseTranscriptLine,
      false,
      page.beforeOffset
    )
    expect(earlier.messages.map((m) => m.id)).toEqual(['u0'])
  })

  it('full read returns every child in file order', async () => {
    const { messages } = await decodeTranscriptStream(
      createReadStream(file),
      file,
      0,
      decodeMuseTranscriptLine,
      false,
      Infinity,
      true
    )
    expect(messages.map((m) => m.id)).toEqual(['u0', 'a1', 'u1', 'a2', 'a3'])
    expect(messages[2]?.transcriptOrder).toBe(messages[3]?.transcriptOrder)
    expect([...messages].sort(compareNativeChatTranscriptMessages).map((m) => m.id)).toEqual([
      'u0',
      'a1',
      'u1',
      'a2',
      'a3'
    ])
  })

  it('live appends emit all children of a frame', async () => {
    const state = createIncrementalTranscriptState()
    const first = await readIncrementalTranscriptMessages(file, state, decodeMuseTranscriptLine)
    expect(first.map((m) => m.id)).toEqual(['u0', 'a1', 'u1', 'a2', 'a3'])
    await appendFile(file, `${frame(userRecord('u2', 'x'), assistant('a4', 'y'))}\n`)
    const next = await readIncrementalTranscriptMessages(file, state, decodeMuseTranscriptLine)
    expect(next.map((m) => [m.id, m.role])).toEqual([
      ['u2', 'user'],
      ['a4', 'assistant']
    ])
  })

  it('journal import keeps each child as its own item', async () => {
    const result = await decodeJsonlReplacementItems({
      filePath: file,
      transcriptAgent: 'muse',
      agent: 'muse',
      sessionId: 'muse-session',
      limits: LEGACY_IMPORT_BLOCK_LIMITS
    })
    expect(result.items).toHaveLength(5)
    expect(
      result.items.map((item) =>
        item.identity.provider === 'legacy' ? item.identity.recordId : null
      )
    ).toEqual(['u0', '#1', '#1#1', '#1#2', 'a3'])
  })

  it('worker forward pages advance the cursor past whole frames only', async () => {
    const page = (fits: number) =>
      readForwardLocalWorkerTranscriptPage(
        file,
        0,
        50,
        decodeMuseTranscriptLine,
        undefined,
        () => fits
      )
    const wholeFrameFirst = await page(2)
    const alone = await page(1)
    const ids = (r: Awaited<ReturnType<typeof page>>) => (r.ok ? r.messages.map((m) => m.id) : r)
    // Two fit: the frame (3 messages) is kept whole rather than cut after its first child.
    expect(ids(wholeFrameFirst)).toEqual(['u0'])
    expect(ids(alone)).toEqual(['u0'])
    const rest = await readForwardLocalWorkerTranscriptPage(
      file,
      alone.ok ? alone.nextOffset : 0,
      50,
      decodeMuseTranscriptLine,
      undefined,
      (m) => m.length
    )
    expect(ids(rest)).toEqual(['a1', 'u1', 'a2', 'a3'])
  })

  it('worker forward page bounds every child when one leading frame exceeds the response budget', async () => {
    const children = Array.from({ length: 450 }, (_, index) =>
      assistant(`big-${index}`, `${index}`.padEnd(1215, 'x'))
    )
    await writeFile(file, `${frame(...children)}\n`)
    const result = await readWorkerTranscript({
      agent: 'muse',
      sessionId: 'muse-session',
      transcriptPath: file,
      offset: 0,
      limit: 50
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.messages).toHaveLength(450)
      expect(result.messages.at(-1)?.id).toBe('big-449')
      expect(result.nextOffset).toBeGreaterThan(0)
      expect(result.limited).toBe(true)
      expect(responseBytes(result.messages)).toBeLessThanOrEqual(
        MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES
      )
    }
  })

  it.each([
    { name: 'long tool inputs', count: 450, args: { command: 'x'.repeat(1190) }, omits: false },
    { name: 'too many children to trim', count: 6000, args: {}, omits: true }
  ])('worker forward page fits one leading frame with $name', async ({ count, args, omits }) => {
    const ids = Array.from({ length: count }, (_, index) => `call-${index}`)
    await writeFile(file, `${frame(...ids.map((id) => toolCall(id, args)))}\n`)
    const result = await readWorkerTranscript({
      agent: 'muse',
      sessionId: 'muse-session',
      transcriptPath: file,
      offset: 0,
      limit: 50
    })
    if (!result.ok) {
      throw new Error(result.reason)
    }
    expect(responseBytes(result.messages)).toBeLessThanOrEqual(MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES)
    const missing = count - result.messages.length
    expect(missing > 0).toBe(omits)
    expect(result.messages.map((m) => m.id)).toEqual(ids.slice(missing))
    expect(result.warnings.some((w) => w.startsWith(`${missing} earlier message(s)`))).toBe(omits)
  })
})

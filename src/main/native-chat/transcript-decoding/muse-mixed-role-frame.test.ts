import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readWorkerTranscript } from '../../runtime/orchestration/workers/transcripts/worker-transcript-read'
import { MAX_WORKER_TRANSCRIPT_RESPONSE_BYTES } from '../../runtime/orchestration/workers/transcripts/worker-transcript-payload'
import { decodeJsonlReplacementItems } from '../agent-session-journal/history-import/journal-jsonl-import'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../agent-session-journal/history-import/journal-transcript-import-limits'
import { readNativeChatTranscriptTailFile } from '../transcript-tail-reader'
import { decodeMuseTranscriptLine } from './transcript-line-decoders-muse'

const AT = 1793949171954000
const assistant = (id: string, text: string) =>
  JSON.stringify({
    id,
    recorded_at: AT,
    payload_type: 'runtime.session',
    payload: { kind: 'run', event: { kind: 'assistant_message_committed', text } }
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
})

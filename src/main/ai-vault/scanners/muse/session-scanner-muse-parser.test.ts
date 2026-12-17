import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { parseMuseSessionContent, parseMuseSessionFile } from './session-scanner-muse-parser'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function museEventLine(payloadType: string, payload: unknown, recordedAt: number): string {
  return JSON.stringify({
    record_type: 'event',
    payload_type: payloadType,
    recorded_at: recordedAt,
    payload
  })
}

it('pairs an intent with one started fallback when matching times exceed the Date range', () => {
  const content = ['first', 'second'].map((id) =>
    museEventLine(
      'runtime.session',
      { kind: 'run', run_id: id, event: { kind: 'started', prompt: 'Check again' } },
      1e20
    )
  )
  content.unshift(
    museEventLine(
      'runtime.user_intent.accepted',
      { intent_id: 'accepted', refill_blocks: [{ kind: 'text', text: 'Check again' }] },
      1e20
    )
  )
  const session = parseMuseSessionContent(
    {
      path: join('muse', 'session.jsonl'),
      mtimeMs: 1_780_000_003_000,
      modifiedAt: '2026-05-01T00:00:03.000Z'
    },
    content.join('\n')
  )
  expect(session?.messageCount).toBe(2)
})

describe('parseMuseSessionFile', () => {
  it('streams BOM/CRLF/UTF-8 records, enforces the record byte budget, and parses trailing lines without newline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-muse-stream-'))
    tempRoots.push(root)
    const sessionFile = join(root, '2026', '05', '01', 'muse-stream-1', 'session.jsonl')
    await mkdir(join(root, '2026', '05', '01', 'muse-stream-1'), { recursive: true })

    const metadataLine = museEventLine(
      'runtime.session.metadata',
      { kind: 'metadata', record: { workspace_root: '/tmp/muse-repo' } },
      1_780_000_000_000_000
    )
    const userLine = museEventLine(
      'runtime.user_intent.accepted',
      { intent_id: 'intent-1', refill_blocks: [{ kind: 'text', text: 'Check 🦀 é 𝄞' }] },
      1_780_000_001_000_000
    )
    const toolNoiseLine = museEventLine(
      'runtime.session',
      { kind: 'run', run_id: 'run-1', event: { kind: 'tool_output', text: 'ignored output' } },
      1_780_000_001_500_000
    )
    const oversizedLine = museEventLine(
      'runtime.session',
      {
        kind: 'run',
        run_id: 'run-1',
        event: {
          kind: 'assistant_message_committed',
          text: 'x'.repeat(MAX_SESSION_TRANSCRIPT_RECORD_BYTES + 256)
        }
      },
      1_780_000_002_000_000
    )
    const trailingFrame = JSON.stringify({
      retained_frame: true,
      children: [
        {
          record_json: museEventLine(
            'runtime.session',
            {
              kind: 'run',
              run_id: 'run-1',
              event: { kind: 'assistant_message_committed', text: 'Trailing reply' }
            },
            1_780_000_003_000_000
          )
        }
      ]
    })

    const prefix = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`${metadataLine}\r\n${userLine}\r\n${toolNoiseLine}\r\n`, 'utf-8')
    ])
    const payload = Buffer.concat([
      prefix,
      Buffer.from(`${oversizedLine}\r\n${trailingFrame}`, 'utf-8')
    ])
    await writeFile(sessionFile, payload)

    const skipped: SkippedTranscriptRecord[] = []
    const session = await parseMuseSessionFile(
      { path: sessionFile, mtimeMs: 1_780_000_003_000, modifiedAt: '2026-05-01T00:00:03.000Z' },
      'linux',
      undefined,
      undefined,
      (records) => skipped.push(...records)
    )

    expect(skipped).toEqual([
      {
        byteOffset: prefix.length,
        approximateBytes: Buffer.byteLength(oversizedLine, 'utf-8') + 1
      }
    ])
    expect(session).toMatchObject({
      agent: 'muse',
      sessionId: 'muse-stream-1',
      cwd: '/tmp/muse-repo',
      title: 'Check 🦀 é 𝄞',
      messageCount: 2,
      previewMessages: [
        { role: 'user', text: 'Check 🦀 é 𝄞' },
        { role: 'assistant', text: 'Trailing reply' }
      ]
    })

    const contentSession = parseMuseSessionContent(
      { path: sessionFile, mtimeMs: 1_780_000_003_000, modifiedAt: '2026-05-01T00:00:03.000Z' },
      payload.toString('utf-8'),
      'linux'
    )
    expect(contentSession).toMatchObject({
      cwd: '/tmp/muse-repo',
      title: 'Check 🦀 é 𝄞',
      messageCount: 2,
      previewMessages: [
        { role: 'user', text: 'Check 🦀 é 𝄞' },
        { role: 'assistant', text: 'Trailing reply' }
      ]
    })
  })
})

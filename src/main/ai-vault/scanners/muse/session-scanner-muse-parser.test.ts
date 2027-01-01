import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import { parseMuseSessionFile } from './session-scanner-muse-parser'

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
  })

  it('derives title and first message from the user skill prompt rather than expanded skill text and deduplicates by run id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-muse-skill-scan-'))
    tempRoots.push(root)
    const sessionDir = join(root, '2026', '05', '01', 'muse-skill-1')
    await mkdir(sessionDir, { recursive: true })
    const sessionFile = join(sessionDir, 'session.jsonl')

    const lines = [
      museEventLine(
        'runtime.session.metadata',
        { kind: 'metadata', record: { workspace_root: '/tmp/muse-repo' } },
        1_780_000_000_000_000
      ),
      // Skill with image and verbatim display prompt (no turn_submit, no runtime.user_intent.accepted).
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-skill-1',
          event: {
            kind: 'started',
            prompt: '[Image #1] /claude-home ARG_TEST\nNEXT /agents-home',
            images: [{ media_type: 'image/png', width: 3, height: 3 }]
          }
        },
        1_780_000_001_000_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-skill-1',
          event: {
            kind: 'user_prompt_display',
            prompt: '/claude-home    ARG_TEST\nNEXT /agents-home'
          }
        },
        1_780_000_001_100_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-skill-1',
          event: {
            kind: 'model_user_messages',
            messages: ['<system-reminder source="skill-body">SECRET_SKILL_TEXT</system-reminder>']
          }
        },
        1_780_000_001_200_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-skill-1',
          event: { kind: 'assistant_message_committed', text: 'Skill reply' }
        },
        1_780_000_002_000_000
      ),
      museEventLine(
        'runtime.session',
        { kind: 'run', run_id: 'run-skill-1', event: { kind: 'terminal', terminal: 'completed' } },
        1_780_000_002_500_000
      ),
      // Plain turn with differing spacing between refill_blocks and started.prompt must count once.
      museEventLine(
        'runtime.user_intent.accepted',
        {
          intent_id: 'run-plain-2',
          refill_blocks: [{ kind: 'text', text: '/claude-home    SECOND' }],
          model_messages: [{ content: [{ kind: 'text', text: '/claude-home SECOND' }] }]
        },
        1_780_000_003_000_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-plain-2',
          event: { kind: 'started', prompt: '/claude-home SECOND' }
        },
        1_780_000_003_100_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-plain-2',
          event: { kind: 'user_prompt_display', prompt: '/claude-home    SECOND' }
        },
        1_780_000_003_200_000
      ),
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-plain-2',
          event: { kind: 'assistant_message_committed', text: 'Plain reply' }
        },
        1_780_000_004_000_000
      ),
      museEventLine(
        'runtime.session',
        { kind: 'run', run_id: 'run-plain-2', event: { kind: 'terminal', terminal: 'completed' } },
        1_780_000_004_500_000
      ),
      // Intent with empty refill_blocks must never fall back to model_messages.
      museEventLine(
        'runtime.user_intent.accepted',
        {
          intent_id: 'run-empty-3',
          refill_blocks: [],
          model_messages: [
            { content: [{ kind: 'text', text: '<system-reminder>HIDDEN</system-reminder>' }] }
          ]
        },
        1_780_000_005_000_000
      ),
      // Non-slash run without accepted intent or display adds no user message.
      museEventLine(
        'runtime.session',
        {
          kind: 'run',
          run_id: 'run-bg-4',
          event: { kind: 'started', prompt: 'Internal summary prompt' }
        },
        1_780_000_006_000_000
      )
    ]
    await writeFile(sessionFile, `${lines.join('\n')}\n`)

    const session = await parseMuseSessionFile(
      { path: sessionFile, mtimeMs: 1_780_000_006_000, modifiedAt: '2026-05-01T00:00:06.000Z' },
      'linux'
    )

    expect(session).toMatchObject({
      agent: 'muse',
      sessionId: 'muse-skill-1',
      title: '/claude-home ARG_TEST NEXT /agents-home',
      messageCount: 4,
      previewMessages: [
        { role: 'user', text: '/claude-home ARG_TEST NEXT /agents-home' },
        { role: 'assistant', text: 'Skill reply' },
        { role: 'user', text: '/claude-home SECOND' },
        { role: 'assistant', text: 'Plain reply' }
      ]
    })
  })

  it('flushes a pending skill prompt at EOF when no reply has been written yet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-muse-skill-eof-'))
    tempRoots.push(root)
    const sessionDir = join(root, '2026', '05', '01', 'muse-skill-eof')
    await mkdir(sessionDir, { recursive: true })
    const sessionFile = join(sessionDir, 'session.jsonl')
    await writeFile(
      sessionFile,
      [
        museEventLine(
          'runtime.session',
          { kind: 'run', run_id: 'run-eof', event: { kind: 'started', prompt: '/plan ship it' } },
          1_780_000_001_000_000
        ),
        museEventLine(
          'runtime.session',
          {
            kind: 'run',
            run_id: 'run-eof',
            event: { kind: 'user_prompt_display', prompt: '/plan   ship it' }
          },
          1_780_000_001_100_000
        )
      ].join('\n')
    )
    const session = await parseMuseSessionFile(
      { path: sessionFile, mtimeMs: 1_780_000_001_100, modifiedAt: '2026-05-01T00:00:01.100Z' },
      'linux'
    )
    expect(session).toMatchObject({
      agent: 'muse',
      sessionId: 'muse-skill-eof',
      title: '/plan ship it',
      messageCount: 1,
      previewMessages: [{ role: 'user', text: '/plan ship it' }]
    })
  })
})

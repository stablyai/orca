import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseKimiSessionFile } from './session-scanner-kimi-parser'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function writeKimiFixture(sessionId: string, wireLines: readonly Record<string, unknown>[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-kimi-parser-'))
  tempRoots.push(root)
  const sessionDir = join(root, 'sessions', 'wd_demo_000000000000', sessionId)
  const wireDir = join(sessionDir, 'agents', 'main')
  await mkdir(wireDir, { recursive: true })
  const statePath = join(sessionDir, 'state.json')
  const modifiedAt = '2026-05-01T00:01:00.000Z'
  await writeFile(
    join(root, 'session_index.jsonl'),
    `${JSON.stringify({ sessionId, workDir: '/tmp/demo-repo' })}\n`
  )
  await writeFile(
    statePath,
    JSON.stringify({
      title: 'Kimi session',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: modifiedAt
    })
  )
  await writeFile(
    join(wireDir, 'wire.jsonl'),
    `${wireLines.map((line) => JSON.stringify(line)).join('\n')}\n`
  )
  return { path: statePath, mtimeMs: Date.parse(modifiedAt), modifiedAt }
}

describe('parseKimiSessionFile', () => {
  it('flushes an interrupted assistant reply before a follow-up user prompt', async () => {
    const file = await writeKimiFixture('session_interrupted', [
      {
        type: 'context.append_message',
        message: { role: 'user', origin: { kind: 'user' }, content: 'First question' }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', part: { type: 'text', text: 'Partial ' } }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', part: { type: 'text', text: 'reply' } }
      },
      {
        type: 'context.append_message',
        message: { role: 'user', origin: { kind: 'user' }, content: 'Second question' }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', part: { type: 'text', text: 'Fresh answer' } }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.end' }
      }
    ])

    const session = await parseKimiSessionFile(file, 'linux')
    expect(session?.messageCount).toBe(4)
    expect(session?.previewMessages.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'Partial reply' },
      { role: 'user', text: 'Second question' },
      { role: 'assistant', text: 'Fresh answer' }
    ])
  })

  it('does not count whitespace-only assistant steps as messages', async () => {
    const file = await writeKimiFixture('session_whitespace', [
      {
        type: 'context.append_message',
        message: { role: 'user', origin: { kind: 'user' }, content: 'Hello' }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'content.part', part: { type: 'text', text: '   \n  ' } }
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.end' }
      }
    ])

    const session = await parseKimiSessionFile(file, 'linux')
    expect(session?.messageCount).toBe(1)
    expect(session?.previewMessages.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'Hello' }
    ])
  })
})

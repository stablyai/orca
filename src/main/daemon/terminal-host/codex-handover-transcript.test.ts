import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  codexHandoverTranscriptUnchanged,
  readCodexHandoverTranscript
} from './codex-handover-transcript'

it('a completed turn cannot authorize exit after a new, malformed or partial record', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-handover-'))
  const id = '12345678-1234-1234-1234-123456789abc'
  const path = join(home, `rollout-2026-11-29T00-00-00-${id}.jsonl`)
  const identity = { codexHome: home, providerSessionId: id, transcriptPath: path }
  const complete = `${[
    { type: 'session_meta', payload: { id } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-one' } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-one' } },
    {
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        thread_id: id,
        thread_settings: { model: 'gpt-5' }
      }
    }
  ]
    .map((record) => JSON.stringify(record))
    .join('\n')}\n`
  try {
    await writeFile(path, complete)
    const proof = await readCodexHandoverTranscript(identity, new AbortController().signal)
    expect(typeof proof).toBe('object')
    if (typeof proof === 'string') {
      throw new Error('missing completion proof')
    }
    expect(await codexHandoverTranscriptUnchanged(proof)).toBe(true)
    await appendFile(
      path,
      `${JSON.stringify({
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'turn-two' }
      })}\n`
    )
    expect(await codexHandoverTranscriptUnchanged(proof)).toBe(false)
    expect(await readCodexHandoverTranscript(identity, new AbortController().signal)).toBe('busy')
    await writeFile(
      path,
      `${complete}${JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-two' } })}\n`
    )
    expect(await readCodexHandoverTranscript(identity, new AbortController().signal)).toBe('busy')
    await writeFile(path, `${complete}{"type":`)
    expect(await readCodexHandoverTranscript(identity, new AbortController().signal)).toBe(
      'unknown'
    )
    await writeFile(path, `${complete}{invalid}\n`)
    expect(await readCodexHandoverTranscript(identity, new AbortController().signal)).toBe(
      'unknown'
    )
    await writeFile(path, complete.replace('"turn-one"', '"different-turn"'))
    expect(await readCodexHandoverTranscript(identity, new AbortController().signal)).toBe(
      'unknown'
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

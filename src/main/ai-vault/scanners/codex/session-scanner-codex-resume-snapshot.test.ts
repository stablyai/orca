import { describe, expect, it } from 'vitest'
import { NO_TRANSCRIPT_MESSAGES } from '../../transcripts/session-transcript-consumers'
import {
  createSnapshottableCodexResumeState,
  restoreCodexSessionResumeState
} from './session-scanner-codex-resume-restore'

const FILE = {
  path: '/codex/sessions/rollout-2026-12-08T10-00-00-019f0000-1111-7222-8333-444444444444.jsonl',
  mtimeMs: 1,
  modifiedAt: '2026-12-08T10:00:00.000Z'
}

function foldedSnapshot(): unknown {
  const state = createSnapshottableCodexResumeState(FILE, null)
  state.consumeLine(
    JSON.stringify({
      timestamp: '2026-12-08T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: 'session-1', cwd: '/repo' }
    })
  )
  return state.snapshot?.()
}

describe('Codex resume snapshots', () => {
  it('round-trips through JSON into an equivalent fold', () => {
    const snapshot = JSON.parse(JSON.stringify(foldedSnapshot()))
    const restored = restoreCodexSessionResumeState(FILE, null, NO_TRANSCRIPT_MESSAGES, snapshot)
    expect(restored?.snapshot?.()).toEqual(snapshot)
  })

  it('follows a resume into another folder before the next turn, ignoring copied parent settings', () => {
    const restored = restoreCodexSessionResumeState(
      FILE,
      null,
      NO_TRANSCRIPT_MESSAGES,
      foldedSnapshot()
    )
    function resume(threadId: string, cwd: string): void {
      const record = {
        timestamp: '2026-12-08T10:01:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_id: threadId,
          thread_settings: { instructions: 'x'.repeat(2048), cwd }
        }
      }
      restored?.consumeLineBytes?.(Buffer.from(JSON.stringify(record)))
    }
    resume('session-1', '/moved')
    resume('parent', '/old')
    expect(restored?.identity?.()?.cwd).toBe('/moved')
  })

  it('treats snapshots from another file, version or shape as a miss', () => {
    const snapshot = JSON.parse(JSON.stringify(foldedSnapshot()))
    const restore = (value: unknown, file = FILE) =>
      restoreCodexSessionResumeState(file, null, NO_TRANSCRIPT_MESSAGES, value)
    expect(restore(snapshot, { ...FILE, path: '/other.jsonl' })).toBeNull()
    expect(restore({ ...snapshot, v: 999 })).toBeNull()
    expect(restore({ ...snapshot, inInitialContext: undefined })).toBeNull()
    expect(
      restore({ ...snapshot, accumulator: { ...snapshot.accumulator, messageCount: '3' } })
    ).toBeNull()
    expect(restore({ ...snapshot, previousTotals: { inputTokens: 1 } })).toBeNull()
    expect(restore('not a snapshot')).toBeNull()
  })
})

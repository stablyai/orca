import { describe, expect, it } from 'vitest'
import type {
  TranscriptMessage,
  TranscriptMessageSink
} from '../../transcripts/session-transcript-consumers'
import { createSnapshottableCodexResumeState } from './session-scanner-codex-resume-restore'

const FILE = {
  path: '/codex/sessions/rollout-2026-12-08T10-00-00-019f0000-1111-7222-8333-444444444444.jsonl',
  mtimeMs: 1,
  modifiedAt: '2026-12-08T10:00:00.000Z'
}

function line(type: string, payload: Record<string, unknown>, timestamp: string): string {
  return JSON.stringify({ timestamp, type, payload })
}

function createRecordingSink(): {
  sink: TranscriptMessageSink
  recorded: TranscriptMessage[]
} {
  const recorded: TranscriptMessage[] = []
  return {
    recorded,
    sink: {
      active: true,
      push(message) {
        recorded.push(message)
      }
    }
  }
}

describe('Codex session scanner parser', () => {
  it('skips legacy user_message and agent_message mirrors in paginated rollouts', async () => {
    const { sink, recorded } = createRecordingSink()
    const state = createSnapshottableCodexResumeState(FILE, null, sink)
    const lines = [
      line(
        'session_meta',
        { id: 'session-paginated-1', cwd: '/repo/app', history_mode: 'paginated' },
        '2026-12-08T10:00:00.000Z'
      ),
      line(
        'response_item',
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Fix flaky retry test' }]
        },
        '2026-12-08T10:00:01.000Z'
      ),
      line(
        'event_msg',
        { type: 'user_message', message: 'Fix flaky retry test' },
        '2026-12-08T10:00:01.000Z'
      ),
      line(
        'event_msg',
        {
          type: 'item_completed',
          item: {
            type: 'UserMessage',
            id: 'user-1',
            content: [{ type: 'text', text: 'Fix flaky retry test' }]
          }
        },
        '2026-12-08T10:00:02.000Z'
      ),
      line(
        'response_item',
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Updated the retry timeout.' }]
        },
        '2026-12-08T10:00:03.000Z'
      ),
      line(
        'event_msg',
        { type: 'agent_message', message: 'Updated the retry timeout.' },
        '2026-12-08T10:00:03.000Z'
      ),
      line(
        'event_msg',
        {
          type: 'item_completed',
          item: {
            type: 'AgentMessage',
            id: 'assistant-1',
            content: [{ type: 'Text', text: 'Updated the retry timeout.' }]
          }
        },
        '2026-12-08T10:00:04.000Z'
      ),
      line(
        'event_msg',
        {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 } },
          model: 'gpt-5.1-codex'
        },
        '2026-12-08T10:00:05.000Z'
      )
    ]

    for (const entry of lines) {
      state.consumeLine(entry)
    }

    const session = await state.finalize('linux')
    expect(session).not.toBeNull()
    expect(session?.title).toBe('Fix flaky retry test')
    expect(session?.lastUserPrompt).toBe('Fix flaky retry test')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(150)
    expect(session?.previewMessages).toEqual([
      expect.objectContaining({ role: 'user', text: 'Fix flaky retry test' }),
      expect.objectContaining({ role: 'assistant', text: 'Updated the retry timeout.' })
    ])
    expect(recorded.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'Fix flaky retry test' },
      { role: 'assistant', text: 'Updated the retry timeout.' }
    ])
  })

  it('still counts user_message and agent_message events in legacy rollouts', async () => {
    const state = createSnapshottableCodexResumeState(FILE, null)
    const lines = [
      line(
        'session_meta',
        { id: 'session-legacy-1', cwd: '/repo/app' },
        '2026-12-08T10:00:00.000Z'
      ),
      line(
        'event_msg',
        { type: 'user_message', message: 'Legacy prompt' },
        '2026-12-08T10:00:01.000Z'
      ),
      line(
        'event_msg',
        { type: 'agent_message', message: 'Legacy answer' },
        '2026-12-08T10:00:02.000Z'
      )
    ]

    for (const entry of lines) {
      state.consumeLine(entry)
    }

    const session = await state.finalize('linux')
    expect(session).not.toBeNull()
    expect(session?.title).toBe('Legacy prompt')
    expect(session?.messageCount).toBe(2)
    expect(session?.previewMessages).toEqual([
      expect.objectContaining({ role: 'user', text: 'Legacy prompt' }),
      expect.objectContaining({ role: 'assistant', text: 'Legacy answer' })
    ])
  })
})

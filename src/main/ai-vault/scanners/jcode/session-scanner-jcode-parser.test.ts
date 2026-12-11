import { describe, expect, it } from 'vitest'
import { parseJcodeSessionContent } from './session-scanner-jcode-parser'

const FILE = {
  path: '/home/dev/.jcode/sessions/jcode-1.json',
  mtimeMs: 1_700_000_000_000,
  modifiedAt: '2026-01-01T00:01:00.000Z'
}

function textContent(text: string): { type: 'text'; text: string }[] {
  return [{ type: 'text', text }]
}

function parseMessages(messages: unknown[]) {
  return parseJcodeSessionContent(
    FILE,
    JSON.stringify({
      id: 'jcode-1',
      working_dir: '/repo',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:01:00.000Z',
      messages
    }),
    'linux'
  )
}

describe('parseJcodeSessionContent', () => {
  it('skips injected <system-reminder> messages from titles, counts, tokens, and previews', () => {
    const session = parseMessages([
      {
        role: 'user',
        content: textContent('<system-reminder>\nWorkspace rules\n</system-reminder>'),
        token_usage: { input_tokens: 500, output_tokens: 0 }
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '<system-reminder>\nGenerated image context\n</system-reminder>' },
          { type: 'image', media_type: 'image/png', data: 'iVBORw0KGgo=' }
        ],
        token_usage: { input_tokens: 300, output_tokens: 0 }
      },
      {
        role: 'user',
        content: textContent('[Scheduled task]\nNightly status check'),
        token_usage: { input_tokens: 200, output_tokens: 0 }
      },
      {
        role: 'user',
        content: textContent('Fix the login redirect'),
        token_usage: { input_tokens: 40, output_tokens: 0 }
      },
      {
        role: 'assistant',
        content: textContent('Updated the redirect handler.'),
        token_usage: { input_tokens: 100, output_tokens: 20 }
      }
    ])

    expect(session?.title).toBe('Fix the login redirect')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(160)
    expect(session?.previewMessages.map((m) => m.text)).toEqual([
      'Fix the login redirect',
      'Updated the redirect handler.'
    ])
  })

  it('keeps real user prompts that mention <system-reminder> mid-message', () => {
    const session = parseMessages([
      {
        role: 'user',
        content: textContent(
          'Explain how <system-reminder>hidden</system-reminder> filtering works'
        )
      }
    ])

    expect(session?.messageCount).toBe(1)
  })
})

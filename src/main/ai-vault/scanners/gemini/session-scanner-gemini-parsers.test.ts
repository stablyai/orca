import { describe, expect, it } from 'vitest'
import { parseGeminiSessionContent } from './session-scanner-gemini-parsers'

describe('Gemini session parser', () => {
  it('parses a JSON session file with user and gemini messages', async () => {
    const jsonContent = JSON.stringify({
      sessionId: 'test-session-123',
      startTime: '2026-12-01T10:00:00.000Z',
      lastUpdated: '2026-12-01T10:05:00.000Z',
      messages: [
        {
          type: 'user',
          content: 'Hello Gemini',
          timestamp: '2026-12-01T10:00:00.000Z'
        },
        {
          type: 'gemini',
          content: 'Hello! How can I help you today?',
          model: 'gemini-2.5-pro',
          tokens: { total: 42 },
          timestamp: '2026-12-01T10:01:00.000Z'
        }
      ]
    })

    const session = await parseGeminiSessionContent(
      {
        path: '/home/user/.gemini/tmp/test/chats/test-session-123.json',
        mtimeMs: 1000,
        modifiedAt: '2026-12-01T10:05:00.000Z'
      },
      jsonContent
    )

    expect(session).not.toBeNull()
    expect(session?.agent).toBe('gemini')
    expect(session?.sessionId).toBe('test-session-123')
    expect(session?.title).toBe('Hello Gemini')
    expect(session?.messageCount).toBe(2)
    expect(session?.model).toBe('gemini-2.5-pro')
    expect(session?.totalTokens).toBe(42)
  })

  it('parses a JSONL session file with incremental lines', async () => {
    const jsonlLines = [
      JSON.stringify({ sessionId: 'jsonl-session-456', startTime: '2026-12-01T11:00:00.000Z' }),
      JSON.stringify({
        type: 'user',
        content: 'Write a quick function',
        timestamp: '2026-12-01T11:00:10.000Z'
      }),
      JSON.stringify({
        type: 'gemini',
        content: 'Here is the function...',
        model: 'gemini-2.5-flash',
        tokens: { total: 30 },
        timestamp: '2026-12-01T11:00:20.000Z'
      }),
      JSON.stringify({ $set: { lastUpdated: '2026-12-01T11:01:00.000Z' } })
    ].join('\n')

    const session = await parseGeminiSessionContent(
      {
        path: '/home/user/.gemini/tmp/test/chats/jsonl-session-456.jsonl',
        mtimeMs: 2000,
        modifiedAt: '2026-12-01T11:01:00.000Z'
      },
      jsonlLines
    )

    expect(session).not.toBeNull()
    expect(session?.agent).toBe('gemini')
    expect(session?.sessionId).toBe('jsonl-session-456')
    expect(session?.title).toBe('Write a quick function')
    expect(session?.messageCount).toBe(2)
    expect(session?.model).toBe('gemini-2.5-flash')
    expect(session?.totalTokens).toBe(30)
  })
})

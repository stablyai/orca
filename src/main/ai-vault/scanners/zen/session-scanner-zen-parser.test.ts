import { describe, expect, it } from 'vitest'
import { parseZenSessionContent } from './session-scanner-zen-parser'
import type { FileWithMtime } from '../../session-scanner-types'

const FILE: FileWithMtime = {
  path: '/Users/dev/.zenagent/projects/app-1234abcd/sessions/20261203-120000.jsonl',
  modifiedAt: '2026-12-03T12:00:00.000Z',
  mtimeMs: 1796000000000
}

const TRANSCRIPT = [
  '{"type": "session", "version": 1, "id": "20261203-120000", "createdAt": 1795999999000, "cwd": "/Users/dev/app"}',
  '{"timestamp": 1795999999000, "type": "mode", "mode": "ask"}',
  '{"timestamp": 1795999999000, "type": "run_start"}',
  '{"role": "user", "content": "fix the parser", "timestamp": 1795999999100}',
  '{"role": "assistant", "content": [{"type": "text", "text": "on it"}], "provider": "deepseek", "model": "deepseek-flash", "usage": {"input": 120, "output": 8}, "timestamp": 1795999999500}',
  '{"timestamp": 1796000000000, "type": "run_end"}',
  ''
].join('\n')

describe('parseZenSessionContent', () => {
  it('reads the header, the first prompt and the answering model', () => {
    const session = parseZenSessionContent(FILE, TRANSCRIPT, 'darwin')

    expect(session?.agent).toBe('zen')
    expect(session?.sessionId).toBe('20261203-120000')
    expect(session?.cwd).toBe('/Users/dev/app')
    expect(session?.title).toBe('fix the parser')
    expect(session?.model).toBe('deepseek-flash')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(128)
  })

  it('ignores run records and survives a torn final line', () => {
    const session = parseZenSessionContent(FILE, `${TRANSCRIPT}{"role": "assis`, 'darwin')

    expect(session?.messageCount).toBe(2)
  })

  it('lists a transcript with no header under its filename', () => {
    const session = parseZenSessionContent(
      FILE,
      '{"role": "user", "content": "hello", "timestamp": 1795999999100}\n',
      'darwin'
    )

    expect(session?.sessionId).toBe('20261203-120000')
    expect(session?.title).toBe('hello')
  })
})

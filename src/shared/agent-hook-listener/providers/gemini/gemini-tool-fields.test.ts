import { expect, it } from 'vitest'
import { extractGeminiToolFields } from './gemini-tool-fields'

const afterAgent = (promptResponse: string) => ({
  session_id: 's1',
  transcript_path: '/tmp/s1.json',
  cwd: '/repo',
  hook_event_name: 'AfterAgent',
  timestamp: '2026-12-14T00:00:00.000Z',
  prompt: 'fix the build',
  prompt_response: promptResponse,
  stop_hook_active: false
})

// Gemini CLI sends this placeholder when a turn ends with no text (cancel, API error).
it('drops Gemini placeholder AfterAgent text but keeps a real reply', () => {
  expect(extractGeminiToolFields('AfterAgent', afterAgent('[no response text]'))).toEqual({})
  expect(extractGeminiToolFields('AfterAgent', afterAgent('Build fixed.'))).toEqual({
    lastAssistantMessage: 'Build fixed.'
  })
})

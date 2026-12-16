import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { geminiAppPrompt } from './gemini-app-prompt'

function message(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

describe('Gemini App disclosure boundary', () => {
  it('removes host context before allowing only the explicit text', () => {
    const request = message('private query')
    expect(geminiAppPrompt(request, { textChars: 8 })).toEqual({ type: 'text', text: 'query' })
    request.blocks.push({ type: 'text', text: 'public' })
    expect(geminiAppPrompt(request)).toBeNull()
    expect(geminiAppPrompt(request, { blocks: 1 })?.text).toBe('public')
    expect(geminiAppPrompt(request, { blocks: -1 })).toBeNull()
  })

  it('refuses remote input, commands, quoted context and oversized messages', () => {
    const request = message('query')
    expect(geminiAppPrompt({ ...request, typedBy: { by: 'device', deviceId: 'm' } })).toBeNull()
    expect(geminiAppPrompt({ ...request, command: { name: 'compact' } })).toBeNull()
    expect(geminiAppPrompt({ ...request, quoted: [[0, 4]] })).toBeNull()
    expect(geminiAppPrompt(message('x'.repeat(64001)))).toBeNull()
  })

  it('binds a fresh task to the host dispatch and keeps its identity out of the text', () => {
    const request = message('ordinary worker preamble')
    request.from = {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'r', taskId: 't', dispatchId: 'd' }
    }
    expect(geminiAppPrompt(request)).toBeNull()
    expect(
      geminiAppPrompt({ ...message('[Gemini App task old]\nquery'), from: request.from })
    ).toBeNull()
    expect(
      geminiAppPrompt({ ...message('[Gemini App task d]\nquery'), from: request.from })
    ).toEqual({
      type: 'text',
      text: 'query',
      _meta: { run: 'r', task: 't', attempt: 'd' }
    })
  })
})

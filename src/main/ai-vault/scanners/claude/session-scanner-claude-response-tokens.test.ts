import { describe, expect, it } from 'vitest'
import { createClaudeSessionResumeState } from './session-scanner-primary-parsers'

const FILE = {
  path: '/tmp/project/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl',
  mtimeMs: 0,
  modifiedAt: '2026-10-29T11:38:20.000Z'
}

// Claude Code writes one line per content block and repeats the response's ids and usage on each.
function blockLine(
  messageId: string,
  requestId: string,
  outputTokens: number,
  blockType: string
): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    cwd: '/tmp/project',
    timestamp: '2026-10-29T11:38:12.000Z',
    requestId,
    uuid: `${messageId}-${blockType}`,
    message: {
      id: messageId,
      model: 'claude-opus-4-1',
      role: 'assistant',
      content: [{ type: blockType }],
      usage: {
        input_tokens: 2,
        output_tokens: outputTokens,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 33250
      }
    }
  })
}

async function totalTokensOf(lines: string[]): Promise<number | undefined> {
  const state = createClaudeSessionResumeState(FILE)
  for (const line of lines) {
    state.consumeLine(line)
  }
  return (await state.finalize('darwin'))?.totalTokens
}

describe('Claude session totalTokens', () => {
  it('counts a response written as several content-block lines once', async () => {
    const lines = ['thinking', 'text', 'tool_use'].map((block) =>
      blockLine('msg-1', 'req-1', 732, block)
    )
    expect(await totalTokensOf(lines)).toBe(33984)
  })

  it('keeps the largest usage of a response whose blocks carry partial counts', async () => {
    const lines = [
      blockLine('msg-1', 'req-1', 8, 'thinking'),
      blockLine('msg-1', 'req-1', 732, 'text'),
      blockLine('msg-2', 'req-2', 10, 'text')
    ]
    expect(await totalTokensOf(lines)).toBe(33984 + 33262)
  })

  it('counts a response once when an incremental read splits its blocks', async () => {
    const cached = createClaudeSessionResumeState(FILE)
    cached.consumeLine(blockLine('msg-1', 'req-1', 732, 'thinking'))
    const appended = cached.clone()
    appended.consumeLine(blockLine('msg-1', 'req-1', 732, 'tool_use'))
    appended.consumeLine(blockLine('msg-2', 'req-2', 10, 'text'))
    expect((await appended.finalize('darwin'))?.totalTokens).toBe(33984 + 33262)
    // A discarded read must not mark responses counted in the cached state.
    cached.consumeLine(blockLine('msg-2', 'req-2', 10, 'text'))
    expect((await cached.finalize('darwin'))?.totalTokens).toBe(33984 + 33262)
  })
})

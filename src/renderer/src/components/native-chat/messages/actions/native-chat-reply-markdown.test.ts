import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { boundNativeChatWindow } from '../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'
import { nativeChatRowTurnKeys } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatReplyMarkdown } from './native-chat-reply-markdown'

function message(
  id: string,
  role: NativeChatMessage['role'],
  ...blocks: NativeChatMessage['blocks']
): NativeChatMessage {
  return { id, role, blocks, source: 'transcript', timestamp: null }
}

const prompt = message('prompt', 'user', { type: 'text', text: 'Verify the build' })
const first = message('first', 'assistant', { type: 'text', text: 'I will check the build.' })
const result = message('result', 'assistant', { type: 'text', text: 'The build passed.' })

describe('nativeChatReplyMarkdown', () => {
  it('keeps each assistant message separate within a turn', () => {
    const history = [prompt, first, result]
    expect(nativeChatRowTurnKeys(history)).toEqual(['prompt', 'prompt', 'prompt'])
    expect(history.slice(1).map(nativeChatReplyMarkdown)).toEqual([
      'I will check the build.',
      'The build passed.'
    ])
  })

  it('preserves an older message after the start of its turn is trimmed', () => {
    const laterPrompt = message('later-prompt', 'user', { type: 'text', text: 'What is next?' })
    const laterReply = message('later-reply', 'assistant', { type: 'text', text: 'Deploy next.' })
    const history = boundNativeChatWindow([prompt, first, result, laterPrompt, laterReply], 3)
    expect(history.map(({ id }) => id)).toEqual(['result', 'later-prompt', 'later-reply'])
    expect(nativeChatReplyMarkdown(history[0])).toBe('The build passed.')
  })

  it('does not publish a partial snapshot when the host shortened the message', () => {
    expect(nativeChatReplyMarkdown({ ...result, shortened: true })).toBe('')
  })

  it('keeps every Markdown text block in order across tool blocks', () => {
    const reply = message(
      'report',
      'assistant',
      { type: 'text', text: '## Verification' },
      { type: 'tool-call', name: 'read', input: { path: 'report.txt' } },
      { type: 'text', text: '```sh\npnpm test\n```' },
      { type: 'text', text: '**Passed.**' }
    )
    expect(nativeChatReplyMarkdown(reply)).toBe(
      '## Verification\n\n```sh\npnpm test\n```\n\n**Passed.**'
    )
  })
})

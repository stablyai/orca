import { describe, expect, it } from 'vitest'
import { plainNativeChatAgentMentions } from './native-chat-agent-mentions'

const mention = (label: string) => ({ label, kind: 'terminal' as const, address: 'term_a1' })

describe('plainNativeChatAgentMentions', () => {
  it('writes a mention label as literal text and drops its framing escapes', () => {
    expect(plainNativeChatAgentMentions('ask @a \\[b\\]_c now', [mention('a [b]_c')])).toBe(
      'ask @a &#91;b&#93;&#95;c now'
    )
  })

  it('keeps a mention in code as it was typed', () => {
    const body = 'ask @Build_terminal, see `@Build_terminal`\n\n```\n@Build_terminal\n```'
    expect(plainNativeChatAgentMentions(body, [mention('Build_terminal')])).toBe(
      'ask @Build&#95;terminal, see `@Build_terminal`\n\n```\n@Build_terminal\n```'
    )
  })

  it('replaces the longer of two labels that start alike', () => {
    expect(plainNativeChatAgentMentions('@a_b and @a', [mention('a'), mention('a_b')])).toBe(
      '@a&#95;b and @a'
    )
  })
})

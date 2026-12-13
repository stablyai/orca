import { describe, expect, it } from 'vitest'
import { TIDY_UP_CHATS, tidyUpPrompt, type TidyUpChat } from './bot-memory-tidy-up'

const chat = (title: string, letter: string, length: number): TidyUpChat => ({
  title,
  lines: [{ by: 'owner', text: letter.repeat(length) }]
})

describe('nightly memory tidy-up prompt chats', () => {
  it('adds no chat once the chat budget is spent', () => {
    const chats = [
      ...Array.from({ length: 10 }, (_, index) => chat(`chat ${index + 1}`, 'a', 6_000)),
      chat('chat 11', 'z', 64_000)
    ]

    const prompt = tidyUpPrompt({ memory: '', files: [], chats, today: '2026-12-12' })
    const section = prompt.slice(prompt.indexOf('## Chat'))
    const bodies = section.split(/\n*## Chat "chat \d+"\n/).filter(Boolean)

    expect(bodies).toHaveLength(10)
    expect(bodies.join('').replace(/\n>+$/, '').length).toBeLessThanOrEqual(TIDY_UP_CHATS.total)
    expect(prompt).not.toContain('chat 11')
    expect(prompt).not.toContain('z'.repeat(100))
  })
})

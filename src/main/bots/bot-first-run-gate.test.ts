// A bot's first run ends when the owner's turn ends, or when its SOUL.md was set up outside the
// chat; when that end cannot be written, the rules must not come back (#52596).
import { describe, expect, it, vi } from 'vitest'
import { createBotFirstRunGate } from './bot-first-run-gate'

const RULES = '## First run'

describe("a bot's first run gate", () => {
  it('gives the rules while the store says the bot is in first run', () => {
    const gate = createBotFirstRunGate({
      rules: RULES,
      inFirstRun: () => true,
      endFirstRun: async () => {}
    })
    expect(gate.rules('bot-1', 'chat')).toBe(RULES)
  })

  it('keeps the rules off when the end could not be written, and writes again later', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const writes: string[] = []
    const gate = createBotFirstRunGate({
      rules: RULES,
      inFirstRun: () => true,
      endFirstRun: async (botId) => {
        writes.push(botId)
        throw new Error('the store is down')
      }
    })
    gate.ended('bot-1', 'chat')
    await Promise.resolve()
    expect(warning).toHaveBeenCalledTimes(1)
    expect(writes).toEqual(['bot-1'])
    expect(gate.rules('bot-1', 'chat')).toBeNull()
    await Promise.resolve()
    expect(warning).toHaveBeenCalledTimes(2)
    expect(writes).toEqual(['bot-1', 'bot-1'])
    warning.mockRestore()
  })

  it('does not end first run when a different session ends', () => {
    const writes: string[] = []
    const gate = createBotFirstRunGate({
      rules: RULES,
      inFirstRun: (_botId, sessionId) => sessionId === 'chat',
      endFirstRun: async (botId) => {
        writes.push(botId)
      }
    })
    gate.ended('bot-1', 'thread')
    expect(gate.rules('bot-1', 'chat')).toBe(RULES)
    expect(writes).toEqual([])
  })

  it('writes the end once when the store takes it', () => {
    let firstRun = true
    const writes: string[] = []
    const gate = createBotFirstRunGate({
      rules: RULES,
      inFirstRun: () => firstRun,
      endFirstRun: async (botId) => {
        writes.push(botId)
        firstRun = false
      }
    })
    gate.ended('bot-1', 'chat')
    expect(gate.rules('bot-1', 'chat')).toBeNull()
    expect(writes).toEqual(['bot-1'])
  })
})

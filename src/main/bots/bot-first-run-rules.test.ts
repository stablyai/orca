// A new bot's first-run rules ride along in the user turn; keep the whole block fenced off.
import { describe, expect, it } from 'vitest'
import { BOT_FIRST_RUN_RULES } from './bot-preamble'

describe('first-run rules', () => {
  it('closes the injected block so the user prompt is not swallowed by it', () => {
    expect(BOT_FIRST_RUN_RULES.startsWith('<orca-first-run>\n\n')).toBe(true)
    expect(BOT_FIRST_RUN_RULES.endsWith('\n\n</orca-first-run>')).toBe(true)
    expect(BOT_FIRST_RUN_RULES.match(/<orca-first-run>/g)).toHaveLength(1)
    expect(BOT_FIRST_RUN_RULES.match(/<\/orca-first-run>/g)).toHaveLength(1)
    expect(BOT_FIRST_RUN_RULES).toContain('[Orca: you are in your first run')
    expect(BOT_FIRST_RUN_RULES).toContain('## First run')
  })
})

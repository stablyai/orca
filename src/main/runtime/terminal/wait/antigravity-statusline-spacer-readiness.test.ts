import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalRows } from '../../../daemon/emulation/terminal-screen-projection'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'

// agy 1.6.3 idle with a custom statusLine whose rows are separated by U+2800 spacer rows.
const BRAILLE_BLANK = '\u2800'
const IDLE_SCREEN = [
  'Antigravity CLI 1.6.3',
  'user@example.com (<plan>)',
  'Gemini Neon (High)',
  '~/repo',
  '─'.repeat(50),
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  '─'.repeat(50),
  '…/repo │ Gemini Neon 1M · 🧠 high',
  BRAILLE_BLANK,
  '📜 ░░░░░░░░░░░░ 0%  🕔 ░░░░░░░░░░░░ 0% (⏳ 1h 00m)  📅 ░░░░░░░░░░░░ 0% (⏳ 1d 00h)',
  BRAILLE_BLANK
]

async function ruledScreenLines(screen: readonly string[]): Promise<string[]> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 20, scrollback: 0 })
  try {
    await emulator.write(screen.join('\r\n'))
    return projectTerminalRows(emulator.getVisibleRows()).lines
  } finally {
    emulator.dispose()
  }
}

describe('Antigravity custom statusLine with braille-blank spacer rows', () => {
  it('reads the idle composer, and still holds a draft', async () => {
    const idle = await ruledScreenLines(IDLE_SCREEN)
    const draft = await ruledScreenLines(
      IDLE_SCREEN.map((row) => (row.startsWith('> Auto mode') ? '> fix the bug' : row))
    )

    expect(evaluateAgentStateRules('antigravity', { readScreenLines: () => idle })).toMatchObject({
      state: 'idle',
      ruleId: 'composer_ready_custom_status_line'
    })
    expect(evaluateAgentStateRules('antigravity', { readScreenLines: () => draft })).toMatchObject({
      state: 'hold'
    })
  })
})

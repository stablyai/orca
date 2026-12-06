import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import {
  getAgentPromptHeldSubmitBudgetMs,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { readVibeComposerDraft } from '../../../../shared/terminal/input/vibe-composer-draft'

// Vibe 3.2.1 on Windows 11 at 120x32, launched as `vibe --agent auto-approve --trust`.
const COMPOSER_ROWS = [
  '──── Mistral Large 4[high] · auto approve ────',
  '> [Pasted 1250 characters] ',
  '',
  '',
  '──────────────────────────────────────────────',
  '← sessions · C:\\work  ctx 0/400k'
]

const PROMPT = Array.from({ length: 60 }, (_, index) => `line ${index + 1} of the brief`).join('\n')

async function paint(rows: string[], cursorRow: number, cursorCol: number) {
  const emulator = new HeadlessEmulator({ cols: 120, rows: 32 })
  await emulator.write(`\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[${cursorRow};${cursorCol}H`)
  return emulator
}

describe('Vibe held paste retry (#56913)', () => {
  it('reads the [Pasted N characters] chip from the > composer row', async () => {
    expect(PROMPT.length).toBe(1250)
    const emulator = await paint(COMPOSER_ROWS, 2, 28)
    // Why a Vibe reader: the shared projection needs a ❯ glyph and leaves this composer unseen.
    expect(projectTerminalVisibleLines(emulator).draft).toBeUndefined()
    expect(readVibeComposerDraft(emulator.getCursorLineContext())).toBe('[Pasted 1250 characters]')
    expect(isHeldAgentPromptDraft('[Pasted 1250 characters]', PROMPT, 1)).toBe(true)
    expect(isHeldAgentPromptDraft('[Pasted 1249 characters]', PROMPT, 1)).toBe(false)
    expect(isHeldAgentPromptDraft('[Pasted 1250 characters]', `${PROMPT}\nmore`, 1)).toBe(false)
    expect(getAgentPromptHeldSubmitBudgetMs('win32', 'mistral-vibe', PROMPT)).toBeGreaterThan(0)
  })

  it('leaves a bare > row alone and reads the composer empty once Vibe takes the paste', async () => {
    const shell = await paint(['> [Pasted 1250 characters]'], 1, 28)
    expect(readVibeComposerDraft(shell.getCursorLineContext())).toBeNull()
    const edited = await paint(
      [
        COMPOSER_ROWS[0],
        '> [Pasted 1250 characters]',
        'and a second line the user typed',
        '',
        COMPOSER_ROWS[4]
      ],
      2,
      28
    )
    expect(readVibeComposerDraft(edited.getCursorLineContext())).toBeNull()
    const taken = await paint([COMPOSER_ROWS[0], '> ', ...COMPOSER_ROWS.slice(2)], 2, 3)
    expect(readVibeComposerDraft(taken.getCursorLineContext())).toBe('')
  })

  it('lets an explicit caller wait extend the held retry past its default window', () => {
    const big = 'x'.repeat(10_600)
    // 15 s default for Vibe; 2 x 166 ms of ingest reserved for the write and the recheck.
    expect(getAgentPromptHeldSubmitBudgetMs('win32', 'mistral-vibe', big)).toBe(15_000)
    expect(getAgentPromptHeldSubmitBudgetMs('win32', 'mistral-vibe', big, 40_000)).toBe(39_668)
    // Why: a shorter wait than the default never shrinks the retry.
    expect(getAgentPromptHeldSubmitBudgetMs('win32', 'mistral-vibe', big, 5_000)).toBe(15_000)
    // A non-TUI agent never retries, however long the caller waits.
    expect(getAgentPromptHeldSubmitBudgetMs('win32', null, big, 40_000)).toBe(0)
  })
})

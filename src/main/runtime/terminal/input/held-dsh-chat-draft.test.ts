import { afterEach, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { readTerminalComposerTypedText } from '../../../../shared/terminal/input/terminal-composer-draft'

const COLS = 60
const PROMPT = 'Reply with exactly OK\nthen stop\nand wait'
// dsh-tui 0.20.2 paints its session entry `⌸` and expand button `⛶` in the theme's inactive color.
const INACTIVE = '\x1b[38;2;102;102;102m'
const RESET = '\x1b[39m'
const FRAME = '─'.repeat(COLS - 4)
const TOP = `  ╭${FRAME}╮`
const BOTTOM = `  ╰${FRAME}╯`

let emulator: HeadlessEmulator | null = null
afterEach(() => {
  emulator?.dispose()
  emulator = null
})

function chatComposer(draft: string[]): string[] {
  return [
    TOP,
    ...draft.map((line, index) =>
      index === 0
        ? `  ${INACTIVE}⌸ ${RESET}❯ ${line}\x1b[${COLS - 2}G${INACTIVE}⛶${RESET}`
        : `      ${line}`
    ),
    BOTTOM
  ]
}

async function paint(
  rows: string[],
  cursorRow: number,
  cursorCol: number
): Promise<HeadlessEmulator> {
  emulator = new HeadlessEmulator({ cols: COLS, rows: rows.length + 2 })
  const painted = rows.map((row, index) => `\x1b[${index + 1};1H${row}`).join('')
  await emulator.write(`\x1b[2J${painted}\x1b[${cursorRow + 1};${cursorCol + 1}H`)
  return emulator
}

/** dsh-tui 0.20.2's chat under a transcript, its native cursor at the end of draft line `cursorLine`. */
function paintChat(draft: string[], cursorLine: number): Promise<HeadlessEmulator> {
  return paint(['  ⏺ OK', '', ...chatComposer(draft)], 3 + cursorLine, 6 + draft[cursorLine].length)
}

it.each([0, 2])(
  'reads a prompt dsh holds in its chat composer with the cursor on line %i (#54634)',
  async (cursorLine) => {
    const terminal = await paintChat(PROMPT.split('\n'), cursorLine)
    const screen = projectTerminalVisibleLines(terminal)

    expect(screen.lines).toEqual(['  ⏺ OK', TOP, '❯', BOTTOM])
    expect(screen.draft).toBe(PROMPT)
    expect(isHeldAgentPromptDraft(screen.draft, PROMPT, 1)).toBe(true)
    expect(readTerminalComposerTypedText(terminal.getCursorLineContext())).toBe(PROMPT)
  }
)

it('keeps prompt and frame glyphs pasted into the chat draft as draft text', async () => {
  const draft = ['see', '⌸ ❯ nested', `╰${'─'.repeat(10)}╯`, 'end']
  const terminal = await paintChat(draft, 1)
  expect(projectTerminalVisibleLines(terminal).draft).toBe(draft.join('\n'))
})

it('reads no draft from the empty chat composer', async () => {
  const terminal = await paintChat([''], 0)
  expect(projectTerminalVisibleLines(terminal).draft).toBeUndefined()
  expect(readTerminalComposerTypedText(terminal.getCursorLineContext())).toBeNull()
})

it('reads no draft when the cursor sits below a closed chat composer', async () => {
  const rows = [...chatComposer(['DRAFT']), '    status', BOTTOM]
  expect(projectTerminalVisibleLines(await paint(rows, 3, 10)).draft).toBeUndefined()
})

it('still reads the dsh-tui 0.17 launchpad draft', async () => {
  const terminal = await paint([TOP, `  │ ❯ DRAFT\x1b[${COLS - 2}G│`, BOTTOM], 1, 11)
  expect(projectTerminalVisibleLines(terminal).draft).toBe('DRAFT')
})

it('reads a long prompt dsh folded into its paste chip as held', async () => {
  const lines = Array.from({ length: 12 }, (_, i) => `Brief line ${i}\twith words about the task`)
  const prompt = lines.join('\n')
  // dsh expands the pasted tabs to 8 spaces before it counts.
  const chars = prompt.replaceAll('\t', ' '.repeat(8)).length
  const chip = `${INACTIVE}▸ 12 lines・${chars} chars・${RESET}Brief li…${INACTIVE}・hover to peek${RESET}`
  const terminal = await paintChat(['', chip, ''], 2)
  const draft = projectTerminalVisibleLines(terminal).draft

  expect(draft).toBe(`▸ 12 lines・${chars} chars・Brief li…・hover to peek`)
  expect(isHeldAgentPromptDraft(draft, prompt, 1)).toBe(true)
  expect(isHeldAgentPromptDraft(draft, `${prompt}\nmore`, 1)).toBe(false)
  expect(isHeldAgentPromptDraft(`▸ 12 行・${chars} 字・Brief・悬停查看`, prompt, 1)).toBe(true)
  expect(isHeldAgentPromptDraft(`mine\n${draft}`, prompt, 1)).toBe(false)
})

it('does not read the vim mode badge as draft text', async () => {
  const vimRow = (badge: string, text: string): string =>
    `  ${INACTIVE}⌸ ${RESET}❯ ${badge} ${text}\x1b[${COLS - 2}G${INACTIVE}⛶${RESET}`
  const empty = await paint(['  ⏺ OK', TOP, vimRow('NORMAL', ''), BOTTOM], 2, 13)
  expect(projectTerminalVisibleLines(empty).draft).toBeUndefined()
  empty.dispose()

  const rows = ['  ⏺ OK', TOP, vimRow('INSERT', 'hello'), '             world', BOTTOM]
  expect(projectTerminalVisibleLines(await paint(rows, 3, 18)).draft).toBe('hello\nworld')
})

it('does not read the effort tier badge on an empty chat composer as draft text', async () => {
  // The badge sits right of the blank caret cell, its letters spaced while they converge.
  for (const badge of [`${' '.repeat(20)}M          A          X`, 'X  H  I  G  H', 'M A X']) {
    const row = `  ${INACTIVE}⌸ ${RESET}❯  \x1b[1;38;2;150;190;255m${badge}\x1b[0m`
    const terminal = await paint(['  ⏺ OK', TOP, row, BOTTOM], 2, 6)
    expect(projectTerminalVisibleLines(terminal).draft).toBeUndefined()
    expect(readTerminalComposerTypedText(terminal.getCursorLineContext())).toBeNull()
    terminal.dispose()
    emulator = null
  }
})

it('reads the chat draft under a top border that carries the session label', async () => {
  const labeled = `  ╭${'─'.repeat(COLS - 20)} my session ──╮`
  const [, ...rest] = chatComposer(PROMPT.split('\n'))
  const terminal = await paint(['  ⏺ OK', labeled, ...rest], 4, 6 + 'then stop'.length)
  const screen = projectTerminalVisibleLines(terminal)

  expect(screen.draft).toBe(PROMPT)
  expect(isHeldAgentPromptDraft(screen.draft, PROMPT, 1)).toBe(true)
})

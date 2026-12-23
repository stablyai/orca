import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  cursorCollapsesPaste,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { readCursorAgentPasteDraft } from '../../../../shared/terminal/input/cursor-agent-composer-draft'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

/** Real Cursor Agent 2026.12.10 captures: its idle composer, then its repaint for a 60-line paste. */
const capture = (name: string): string =>
  readFileSync(join(__dirname, `../../__fixtures__/cursor-2026-12-10-composer-${name}.txt`), 'utf8')
const IDLE = capture('idle')
const HELD = capture('held-paste')
const brief = (lines: number): string =>
  Array.from({ length: lines }, (_, line) => `brief line ${line + 1}`).join('\n')

async function readDraft(...screens: string[]): Promise<string | undefined> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  await emulator.write(screens.join(''))
  return readCursorAgentPasteDraft(projectTerminalVisibleLines(emulator).lines) ?? undefined
}

it('reads only a paste chip alone in the composer, and matches it only to its own prompt', async () => {
  const held = await readDraft(IDLE, HELD)
  expect(held).toBe('[Pasted text #1 +60 lines]')
  expect(isHeldAgentPromptDraft(held, brief(60), 1)).toBe(true)
  expect(isHeldAgentPromptDraft(held, brief(40), 1)).toBe(false)

  expect(await readDraft(IDLE)).toBeUndefined()
  const chip = '\u2192 [Pasted text #1 +60 lines]'
  expect(readCursorAgentPasteDraft([`  ${chip} and my own words`])).toBeNull()
  expect(readCursorAgentPasteDraft([`  ${chip}[Pasted text #2 +1 lines]`])).toBeNull()
  // An older chip above the composer is not what Enter would submit.
  expect(readCursorAgentPasteDraft([`  ${chip}`, '  \u2192 Add a follow-up'])).toBeNull()
})

it.each([
  ['a slash command', '/clear', false],
  ['800 chars', 'x'.repeat(800), false],
  ['801 chars', 'x'.repeat(801), true],
  ['801 chars once tabs widen', `\t${'x'.repeat(799)}`, true],
  ['800 chars once CRLF narrows', '\r\n'.repeat(800), false],
  ['801 chars once CRLF narrows', '\r\n'.repeat(801), true]
])('knows whether Cursor collapses %s', (_label, prompt, collapses) => {
  expect(cursorCollapsesPaste(prompt)).toBe(collapses)
})

it('leaves a paste Cursor drew before Enter to that Enter', async () => {
  // The chip staying up would earn a second Enter if the send still waited on it.
  const pane = await startHeldPromptPane({ agent: 'cursor', idleScreen: IDLE, afterPaste: HELD })
  try {
    expect((await pane.send(brief(60), { inputKind: 'orchestration' })).accepted).toBe(true)
    expect(pane.bareEnters()).toBe(1)
  } finally {
    await pane.exit()
  }
})

it('presses Enter again when Cursor read the paste only after the first Enter', async () => {
  const pane = await startHeldPromptPane({
    agent: 'cursor',
    idleScreen: IDLE,
    onEnter: (enters) =>
      enters === 1 ? HELD : `\x1b[H\x1b[2J${IDLE}\x1b]0;\u280b Cursor Agent\x07`
  })
  try {
    expect((await pane.send(brief(60), { inputKind: 'orchestration' })).accepted).toBe(true)
    expect(pane.bareEnters()).toBe(2)
  } finally {
    await pane.exit()
  }
})

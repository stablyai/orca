import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import {
  claudeCompactingOnScreen,
  claudeReplyScreen,
  claudeTurnDoneOnScreen,
  unwrapTerminalLines
} from './claude-model-wait-screen'

const FOOTER = '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt'

// Drawn by Claude 2.1.330 on a worker whose turn had ended while a background shell ran on; a
// subagent hook then reopened model time, and the screen check sent a false waiting notice.
it('reads a turn Claude shows as done, with a shell still running, as waiting on nothing', () => {
  const screen = [
    '⏺ Both PR branches are updated locally. Waiting for the fixed-build 50-pane run.',
    '✻ Cooked for 8m 52s · done 1:31 AM · 1 shell still running',
    '❯',
    FOOTER
  ]
  expect(claudeTurnDoneOnScreen(screen)).toBe(true)
})

it('reads a stalled request, and a reply that says done, as still waiting', () => {
  expect(
    claudeTurnDoneOnScreen([
      '⏺ The build is done · tests next.',
      '✻ Waiting for API response · will retry in 3m 32s · check your network',
      '❯',
      FOOTER
    ])
  ).toBe(false)
  expect(claudeTurnDoneOnScreen(['· Whirlpooling… (11m 27s)', '❯', FOOTER])).toBe(false)
})

// A compaction's request writes no api-request row, so only its spinner says one is out.
it('reads a compaction in progress from its spinner', () => {
  expect(claudeCompactingOnScreen(['✻ Compacting conversation… (1m 34s)', '❯', FOOTER])).toBe(true)
  expect(claudeCompactingOnScreen(['· Whirlpooling… (11m 27s)', '❯', FOOTER])).toBe(false)
  // A 20-column pane wraps the spinner's words onto rows of their own.
  expect(claudeCompactingOnScreen(['✻ Compacting', 'conversation… (1m', '34s)', '❯'])).toBe(true)
})

it('ignores wrapped footer and spinner rows at narrow widths and still detects wrapped done status', () => {
  const wide = [
    '⏺ Reading the config',
    '✻ Waiting for API response · will retry in 3m 32s · check your network',
    '─'.repeat(80),
    '❯',
    '─'.repeat(80),
    FOOTER
  ]
  // Split at 55 columns so "esc to interrupt" wraps onto a continuation row.
  const narrow = [
    '⏺ Reading the config',
    '✻ Waiting for API response · will retry in 3m 32s ·',
    'check your network',
    '─'.repeat(55),
    '❯',
    '─'.repeat(55),
    FOOTER.slice(0, 55),
    FOOTER.slice(55)
  ]
  expect(claudeReplyScreen(narrow)).toBe(claudeReplyScreen(wide))
  expect(
    claudeTurnDoneOnScreen(['⏺ Reading the config', '✻ Cooked for 8m 52s', '· done 1:31 AM', '❯'])
  ).toBe(true)
})

it('preserves spinner tokens across 80 -> 32 -> 80 wrap and detects wrapped done lines at 24 and 35 columns', async () => {
  const spinner = '✻ Zigzagging… (10m 8s · ↓ 1.2k tokens)'
  const wide = ['⏺ Reading the config', spinner, '❯', FOOTER]
  // At 32 columns, "tokens)" splits into "t" + "okens)".
  const narrow32 = [
    '⏺ Reading the config',
    spinner.slice(0, 32),
    spinner.slice(32),
    '❯',
    FOOTER.slice(0, 32),
    FOOTER.slice(32)
  ]
  expect(claudeReplyScreen(narrow32)).toBe(claudeReplyScreen(wide))
  expect(claudeReplyScreen(narrow32)).toContain('↓ 1.2k')

  // At 24 columns, "· done" splits into "· do" + "ne".
  const doneLine = '✻ Cooked for 8m 52s · done 1:31 AM · 1 shell still running'
  const wrapAt = (text: string, cols: number): string[] => {
    const out: string[] = []
    for (let i = 0; i < text.length; i += cols) {
      out.push(text.slice(i, i + cols).trimEnd())
    }
    return out
  }
  expect(claudeTurnDoneOnScreen(['⏺ Reply', ...wrapAt(doneLine, 24), '❯'])).toBe(true)
  // At 35 columns, "· 1 shell still running" starts a wrapped continuation row with "· ".
  expect(claudeTurnDoneOnScreen(['⏺ Reply', ...wrapAt(doneLine, 35), '❯'])).toBe(true)

  // With a real headless emulator, unwrapped logical lines stay identical across 80 -> 32 -> 80 and 24/35 cols.
  for (const cols of [24, 32, 35, 80]) {
    const emulator = new HeadlessEmulator({ cols, rows: 20 })
    try {
      await emulator.write(`⏺ Reading the config\r\n${spinner}\r\n❯\r\n${FOOTER}\r\n`)
      const proj = projectTerminalVisibleLines(emulator)
      const logical = unwrapTerminalLines(proj.lines, proj.tailRows)
      expect(claudeReplyScreen(logical)).toBe(claudeReplyScreen(wide))
    } finally {
      emulator.dispose()
    }
  }
  for (const cols of [24, 35]) {
    const emulator = new HeadlessEmulator({ cols, rows: 20 })
    try {
      await emulator.write(`⏺ Reply\r\n${doneLine}\r\n❯\r\n${FOOTER}\r\n`)
      const proj = projectTerminalVisibleLines(emulator)
      const logical = unwrapTerminalLines(proj.lines, proj.tailRows)
      expect(claudeTurnDoneOnScreen(logical, { logical: true })).toBe(true)
    } finally {
      emulator.dispose()
    }
  }

  // A distinct active status row after an earlier turn's done line is never read as done.
  const activeAfterDone = [
    '✻ Cooked for 8m 52s · done 1:31 AM',
    '· Waiting for API response · will retry in 3m 32s',
    '❯'
  ]
  expect(claudeTurnDoneOnScreen(activeAfterDone, { logical: true })).toBe(false)
  expect(claudeTurnDoneOnScreen(activeAfterDone)).toBe(false)

  // A 3-row hard-wrapped done line without wrap metadata still finds "· done".
  expect(
    claudeTurnDoneOnScreen([
      '⏺ Reply',
      '✻ Cooked for 8m 52s · done',
      '1:31 AM',
      '· 1 shell still running',
      '❯'
    ])
  ).toBe(true)
})

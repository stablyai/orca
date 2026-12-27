import { expect, it } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { createTerminalLineRing } from '../output/tail/terminal-line-ring'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { isQuietReadyScreenBody } from './terminal-wait-detection'
import { buildTerminalWaitText } from './terminal-wait-tail-state'
import { askingText } from './wait-text-questions'

const RULE = '─'.repeat(80)
const row = (number: number, text: string) => `\x1b[${number};1H${text}`
const composerAt = (top: number) =>
  row(top, RULE) + row(top + 1, '❯ ') + row(top + 2, RULE) + row(top + 3, '  echo · ~/repo · YOLO')

// Muse Code 1.5.5 paints with cursor moves, then erases rows to fit a notice above its composer.
const HEADER = `\n\n\n\n${row(2, '  \x1b[1mMuse Code\x1b[22m 1.5.5')}`
const NOTICE =
  row(4, '\x1b[2K') +
  row(5, '\x1b[2K') +
  row(4, '  1 optional MCP server unavailable (ctrl+o to expand)') +
  row(6, '\x1b[J')
const READY = HEADER + composerAt(4)
const READY_WITH_NOTICE = READY + NOTICE + composerAt(6)
const THEME_PICKER =
  HEADER +
  row(4, RULE) +
  row(5, "  Colors for your terminal's background") +
  row(6, '  ⟩ Match my terminal') +
  row(7, '    Dark') +
  row(8, RULE)

async function isReady(output: string, agent: TuiAgent | null): Promise<boolean> {
  const { text, hasVerticalControl } = normalizeTerminalChunk(output)
  const tail = appendNormalizedToTailBuffer(
    createTerminalLineRing({ trackSentinels: true }),
    '',
    text,
    null,
    hasVerticalControl
  )
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  try {
    await emulator.write(output)
    return isQuietReadyScreenBody(
      askingText(() => buildTerminalWaitText(tail.lines, tail.partialLine, () => '')),
      agent,
      () => projectTerminalVisibleLines(emulator).lines
    )
  } finally {
    emulator.dispose()
  }
}

it('reads a launched Muse as ready from its screen once a notice erased the header from the tail', async () => {
  expect(await isReady(READY, 'muse')).toBe(true)
  expect(await isReady(READY_WITH_NOTICE, 'muse')).toBe(true)

  expect(await isReady(THEME_PICKER, 'muse')).toBe(false)
  expect(await isReady(`${READY_WITH_NOTICE}${row(11, 'Do you trust this folder?')}`, 'muse')).toBe(
    false
  )
  expect(await isReady(READY_WITH_NOTICE, null)).toBe(false)
  expect(await isReady(READY_WITH_NOTICE, 'codex')).toBe(false)
})

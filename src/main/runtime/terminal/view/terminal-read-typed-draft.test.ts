import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { readTerminalComposerTypedText } from '#shared/terminal/input/terminal-composer-draft'

const FRAME = '─'.repeat(80)

async function projectVisible(data: string) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(data)
    return projectTerminalVisibleLines(emulator)
  } finally {
    emulator.dispose()
  }
}

it('reports a verified empty draft while omitting an untyped dim suggestion', async () => {
  const projection = await projectVisible(
    `${FRAME}\r\n❯ \x1b[2mproceed with the release\r\n  and close the pull request\x1b[22m\x1b[1A\x1b[3G`
  )
  expect(projection.draft).toBe('')
  expect(projection.lines.join('\n')).not.toContain('proceed with the release')
})

it('keeps typed text when the caret sits on a dim completion', async () => {
  const projection = await projectVisible(
    `\x1b[?25l${FRAME}\r\n❯ /mo\x1b7\x1b[7md\x1b[27m\x1b[2mel\x1b[22m\r\n${FRAME}\x1b8`
  )
  expect(projection.draft).toBe('/mo')
})

it('reads a dim suggestion as empty after full-screen Claude loses focus', async () => {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(
      `\x1b[?1049h\x1b[?1004h\x1b[?25l\x1b[H${FRAME}\r\n❯ \x1b7\x1b[2mrun the tests again\x1b[0m\r\n${FRAME}\x1b8`
    )
    expect(readTerminalComposerTypedText(emulator.getCursorLineContext())).toBe('')
  } finally {
    emulator.dispose()
  }
})

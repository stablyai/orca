import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'

const FRAME = '─'.repeat(80)

async function projectVisible(data: string, observe = false) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(data)
    return projectTerminalVisibleLines(emulator, undefined, observe)
  } finally {
    emulator.dispose()
  }
}

it('omits a dim prompt suggestion that the user has not typed', async () => {
  const projection = await projectVisible(
    `${FRAME}\r\n❯ \x1b[2mproceed with the release\r\n  and close the pull request\x1b[22m\x1b[1A\x1b[3G`
  )
  expect(projection.draft).toBeUndefined()
  expect(projection.lines.join('\n')).not.toContain('proceed with the release')
})

it('keeps typed text when the caret sits on a dim completion', async () => {
  const projection = await projectVisible(
    `\x1b[?25l${FRAME}\r\n❯ /mo\x1b7\x1b[7md\x1b[27m\x1b[2mel\x1b[22m\r\n${FRAME}\x1b8`
  )
  expect(projection.draft).toBe('/mo')
})

it('separates an observed empty frame from missing and ambiguous drafts', async () => {
  const frame = (text: string) => `${FRAME}\r\n❯ ${text}\x1b7\r\n${FRAME}\x1b8`
  const empty = await projectVisible(frame(''), true)
  const log = await projectVisible('output\r\n❯ ', true)
  expect(empty.draft).toBeUndefined()
  expect(log.draft).toBeUndefined()
  expect(empty.observation).toBe('empty')
  expect(log.observation).toBe('unrecognized')
  expect((await projectVisible(frame('   '), true)).observation).toBe('ambiguous')
  const text = await projectVisible(frame('中文\r\n  草稿'), true)
  expect(text.observation).toBe('text')
  expect(text.draft).toBe('中文\n草稿')
  expect(text.lines.join('')).not.toContain('草稿')
})

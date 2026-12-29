import { Terminal } from '@xterm/headless'
import type { Terminal as PaneTerminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { savedHistoryCoversScrollback } from './saved-history-coverage'

const lines = (first: number, last: number, tail = ''): string =>
  Array.from({ length: last - first + 1 }, (_, i) => `line ${first + i}${tail}`).join('\r\n')

async function coversPane(shown: string, saved: string): Promise<boolean> {
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: 500, allowProposedApi: true })
  await new Promise<void>((done) => terminal.write(shown, done))
  return savedHistoryCoversScrollback(terminal as unknown as PaneTerminal, saved)
}

it('keeps the only copy of output that a shorter saved history lacks', async () => {
  expect(await coversPane(lines(1, 300), lines(201, 300))).toBe(false)
  expect(await coversPane(lines(1, 300), '')).toBe(false)
})

it('counts a wrapped line once, and lets the saved history lack the newest lines', async () => {
  const wide = 'x'.repeat(100)
  expect(await coversPane(lines(1, 100, wide), lines(1, 99, wide))).toBe(true)
})

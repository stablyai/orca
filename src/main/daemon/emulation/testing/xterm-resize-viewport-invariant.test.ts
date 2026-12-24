// Fuzz the patched xterm Buffer._reflowSmaller: a resize must keep the viewport inside the buffer, or later scrolls crash or lose output (#76192).
import '../xterm-env-polyfill'
import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import { readHeadlessTerminalRows } from '../headless-terminal-rows'
import { writeTerminal } from './serialize-grid-roundtrip'

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function viewportPastBufferEnd(terminal: Terminal): string | undefined {
  for (const buffer of [terminal.buffer.normal, terminal.buffer.alternate]) {
    // The alternate buffer has no lines until its first activation.
    if (buffer.length > 0 && buffer.length < buffer.baseY + terminal.rows) {
      return `${buffer.type} has ${buffer.length} lines for ybase ${buffer.baseY} + ${terminal.rows} rows`
    }
  }
  return undefined
}

function fuzzSeed(seed: number): string | undefined {
  const random = seededRandom(seed)
  const pick = (count: number): number => Math.floor(random() * count)
  // Daemon-backed runtime mirrors use scrollback 0, where a narrowing reflow is always at max length.
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: 0, allowProposedApi: true })
  try {
    for (let step = 0; step < 40; step++) {
      let churn = ''
      for (let op = 0; op < 4; op++) {
        const count = 1 + pick(10)
        const row = 1 + pick(terminal.rows)
        churn += [
          `line ${'x'.repeat(pick(30))}\r\n`.repeat(count),
          `\x1b[${count}L`,
          `\x1b[${count}M`,
          `\x1b[${count}S`,
          `\x1b[${count}T`,
          `\x1b[${row};${1 + pick(terminal.rows)}r\x1b[${row};1H`,
          random() < 0.5 ? '\x1b[?1049h' : '\x1b[?1049l'
        ][pick(7)]
      }
      writeTerminal(terminal, churn)
      terminal.resize(8 + pick(34), 4 + pick(18))
      const violation = viewportPastBufferEnd(terminal)
      if (violation) {
        return `seed ${seed} step ${step}: ${violation}`
      }
      writeTerminal(terminal, `\r\na${step}\r\nb${step}\r\nc${step}\x1b[K\r\n`)
      const rows = readHeadlessTerminalRows(terminal, undefined, { clipToGrid: true })
      if (!rows.some((row) => row.text === `c${step}`)) {
        return `seed ${seed} step ${step}: last printed line is not visible`
      }
    }
    return undefined
  } catch (error) {
    return `seed ${seed} threw: ${String(error)}`
  } finally {
    terminal.dispose()
  }
}

describe('patched xterm Buffer._reflowSmaller', () => {
  it('keeps the viewport inside the buffer and the last printed line visible after every resize', () => {
    const failures: string[] = []
    for (let seed = 1; seed <= 15; seed++) {
      const failure = fuzzSeed(seed)
      if (failure) {
        failures.push(failure)
      }
    }
    expect(failures).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import {
  awaitTerminalLaunchPaint,
  observeTerminalCommandPaint,
  type TerminalCommandPaintRecord
} from './terminal-command-paint-record'

const START = '\x1b]133;C\x07'
const FINISH = '\x1b]133;D;0\x07'
const PROMPT = '\x1b]133;A\x07user@host$ \x1b]133;B\x07'

/** Feeds reads as PTY ingestion does: each normalized with the carry the last one left. */
function pane() {
  const record: TerminalCommandPaintRecord = {}
  let pendingAnsi = ''
  let at = 0
  return {
    feed(...reads: string[]) {
      for (const data of reads) {
        const normalized = normalizeTerminalChunk(data, pendingAnsi)
        pendingAnsi = normalized.pendingAnsi
        observeTerminalCommandPaint(record, data, normalized.text, (at += 1))
      }
    },
    launch: () => awaitTerminalLaunchPaint(record),
    gap: () => record.commandPaint?.noteGap(),
    awaitsLaunchPaint: () => record.commandPaint?.awaitsLaunchPaint() ?? false
  }
}

describe('a fresh explicit-command launch', () => {
  it('awaits paint while silent or control-only, with or without markers', () => {
    const markerless = pane()
    markerless.launch()
    markerless.feed('\x1b[?25l\r\n', '\x1b[2J\x1b[H')
    expect(markerless.awaitsLaunchPaint()).toBe(true)

    const marked = pane()
    marked.launch()
    marked.feed(`${START}\x1b[?1049h`, '\x1b[')
    marked.feed('31m')
    expect(marked.awaitsLaunchPaint()).toBe(true)
    marked.feed('Ready')
    expect(marked.awaitsLaunchPaint()).toBe(false)
  })

  it('keeps a pending launch armed through an output gap, until visible output resumes', () => {
    const terminal = pane()
    terminal.launch()
    terminal.feed(`${START}\x1b[?25l`)
    terminal.gap()
    expect(terminal.awaitsLaunchPaint()).toBe(true)
    terminal.feed('\x1b[2J')
    expect(terminal.awaitsLaunchPaint()).toBe(true)
    terminal.feed('Ready')
    expect(terminal.awaitsLaunchPaint()).toBe(false)
  })

  it('does not take a banner or echoed line before its command start as its paint', () => {
    const terminal = pane()
    terminal.launch()
    terminal.feed('Welcome\r\nclaude\r\n')
    expect(terminal.awaitsLaunchPaint()).toBe(false)
    terminal.feed(START)
    expect(terminal.awaitsLaunchPaint()).toBe(true)
    terminal.feed('Ready')
    expect(terminal.awaitsLaunchPaint()).toBe(false)
  })

  it('counts paint in the same read as its command start', () => {
    const terminal = pane()
    terminal.launch()
    terminal.feed(`claude\r\n${START}Ready`)
    expect(terminal.awaitsLaunchPaint()).toBe(false)

    const restarted = pane()
    restarted.launch()
    restarted.feed(`${START}${FINISH}${START}`)
    expect(restarted.awaitsLaunchPaint()).toBe(true)
  })

  it.each([false, true])('keeps coalesced paint from the current command (early: %j)', (early) => {
    const terminal = pane()
    if (!early) {
      terminal.launch()
    }
    terminal.feed(`${START}Ready${START}`)
    if (early) {
      terminal.launch()
    }
    expect(terminal.awaitsLaunchPaint()).toBe(false)
  })

  it('does not borrow coalesced paint from before the first start or across a finish', () => {
    const terminal = pane()
    terminal.launch()
    terminal.feed(`Banner${START}Previous${FINISH}Prompt${START}${START}`)
    expect(terminal.awaitsLaunchPaint()).toBe(true)
    terminal.feed('Ready')
    expect(terminal.awaitsLaunchPaint()).toBe(false)
  })

  it('keeps what the observer saw when the launch metadata arrives after the start', () => {
    const painted = pane()
    painted.feed(START, 'Ready')
    painted.launch()
    expect(painted.awaitsLaunchPaint()).toBe(false)

    const silent = pane()
    silent.feed(START)
    silent.launch()
    expect(silent.awaitsLaunchPaint()).toBe(true)
    silent.feed('Ready')
    expect(silent.awaitsLaunchPaint()).toBe(false)
  })

  it('counts a prompt after a finish (ssh into a shell that marks D first), however reads split', () => {
    const splits = [
      [START, `${FINISH}${PROMPT}`],
      [START, FINISH, PROMPT],
      [START, FINISH, '\x1b]133;A\x07', 'user@host$ ']
    ]
    for (const reads of splits) {
      const terminal = pane()
      terminal.launch()
      terminal.feed(...reads)
      expect(terminal.awaitsLaunchPaint(), JSON.stringify(reads)).toBe(false)
      // The launch painted: a later silent command does not re-arm the gate.
      terminal.feed(START)
      expect(terminal.awaitsLaunchPaint(), JSON.stringify(reads)).toBe(false)
    }
  })
})

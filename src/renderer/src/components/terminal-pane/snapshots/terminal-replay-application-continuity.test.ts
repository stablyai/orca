import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/headless'
import {
  buildParityMainBufferSnapshot,
  createRendererParityTerminal,
  writeToTerminal
} from '../../../../../shared/terminal/replay/testing/terminal-restore-parity-fixture'
import { isTerminalOnAlternateScreen } from '@/lib/pane-manager/terminal-output/terminal-output-screen'
import { readTerminalMouseEncoding } from '#shared/terminal/protocol/input-modes/terminal-mouse-encoding'
import { buildMainModelSnapshotReplayWrites } from './terminal-snapshot-replay-paint'

async function replayInto(
  terminal: Terminal,
  model: ReturnType<typeof createRendererParityTerminal>,
  paneOnAlternateScreen: boolean
): Promise<void> {
  const snapshot = buildParityMainBufferSnapshot(model, 1)
  for (const write of buildMainModelSnapshotReplayWrites(snapshot, { paneOnAlternateScreen })) {
    await writeToTerminal(terminal, write)
  }
}

function row(terminal: Terminal, index: number): string {
  return terminal.buffer.active.getLine(index)?.translateToString(true) ?? ''
}

describe('replay recovers from a stranded shift-out', () => {
  // Ground GL because replay renders through it, while preserving app-owned G-set designations.
  it('renders the restored frame as ASCII even if the gap stranded a shift-out', async () => {
    const model = createRendererParityTerminal({ cols: 20, rows: 4 })
    const pane = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await writeToTerminal(model.terminal, 'qqq plain text')
      await writeToTerminal(pane, '\x1b(B\x1b)0\x0e')

      await replayInto(pane, model, false)

      expect(row(pane, 0)).toBe('qqq plain text')
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })
})

describe('real TUI shapes survive a replay', () => {
  // Alt snapshot redeclares region/cursor state; restored model must replace the gap’s state.
  it('keeps an editor scroll region and status line after a replay', async () => {
    const model = createRendererParityTerminal({ cols: 20, rows: 6 })
    const pane = new Terminal({ cols: 20, rows: 6, allowProposedApi: true })
    try {
      await writeToTerminal(model.terminal, '\x1b[?1049h\x1b[1;5r\x1b[1;1Hline one')
      await writeToTerminal(model.terminal, '\x1b[6;1H-- INSERT --')
      // The gap left a different region and a stranded origin mode behind.
      await writeToTerminal(pane, '\x1b[?1049h\x1b[2;3r\x1b[?6h')

      await replayInto(pane, model, true)
      // Exercise restored margins by scrolling; painted rows alone cannot prove the region returned.
      await writeToTerminal(pane, '\x1b[5;1H\n\nscrolled')

      // Row 6 is outside the model's 1;5 region and must not have moved.
      expect(row(pane, 5)).toBe('-- INSERT --')
      expect(row(pane, 4)).toBe('scrolled')
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })

  // No buffer switch: only the baseline restores overwrite semantics instead of stranded insert mode.
  it('keeps a live repaint overwriting when the gap stranded insert mode', async () => {
    const model = createRendererParityTerminal({ cols: 12, rows: 3 })
    const pane = new Terminal({ cols: 12, rows: 3, allowProposedApi: true })
    try {
      await writeToTerminal(model.terminal, 'OLDTEXT')
      await writeToTerminal(pane, '\x1b[4h')

      await replayInto(pane, model, false)
      await writeToTerminal(pane, '\x1b[1;1HNEW')

      expect(row(pane, 0)).toBe('NEWTEXT')
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })

  // SerializeAddon omits ?25h (default visible) and emits ?25l only when hidden; ground DECTCEM at the final payload head so hidden-cursor TUIs do not flash between preamble and payload.
  it('restores cursor visibility when the gap stranded ?25l without flashing ?25h on hidden-cursor preambles', async () => {
    const model = createRendererParityTerminal({ cols: 20, rows: 4 })
    const pane = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await writeToTerminal(model.terminal, '\x1b[?25lSigning in...\x1b[?25h\r\n> ')
      await writeToTerminal(pane, '\x1b[?25lSigning in...')

      await replayInto(pane, model, false)
      expect(pane.modes.showCursor).toBe(true)

      await writeToTerminal(model.terminal, '\x1b[?25l')
      await writeToTerminal(pane, '\x1b[?25l')
      const hiddenSnapshot = buildParityMainBufferSnapshot(model, 2)
      const [preamble, payload] = buildMainModelSnapshotReplayWrites(hiddenSnapshot, {
        paneOnAlternateScreen: false
      })
      await writeToTerminal(pane, preamble)
      expect(pane.modes.showCursor).toBe(false)
      await writeToTerminal(pane, payload)
      expect(pane.modes.showCursor).toBe(false)
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })

  // A stale tracking mode leaves the wheel dead; a lost encoding garbles a live TUI's reports.
  it('drops mouse tracking the app turned off and keeps the encoding an older host omits', async () => {
    const model = createRendererParityTerminal({ cols: 20, rows: 4 })
    const pane = new Terminal({ cols: 20, rows: 4, allowProposedApi: true })
    try {
      await writeToTerminal(model.terminal, 'inline')
      await writeToTerminal(pane, '\x1b[?1049h\x1b[?1002h\x1b[?1006hview')

      await replayInto(pane, model, true)
      expect(pane.modes.mouseTrackingMode).toBe('none')

      // The model never saw ?1006h, so its snapshot carries no encoding.
      await writeToTerminal(model.terminal, '\x1b[?1049h\x1b[?1002hdiff')
      await replayInto(pane, model, false)

      expect(pane.modes.mouseTrackingMode).toBe('drag')
      expect(readTerminalMouseEncoding(pane)).toBe('sgr')
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })

  // ?1049h banks the cursor the shell resumes at; homing it first puts the next prompt over old output.
  it('returns the shell to its own row when the app exits after a replay', async () => {
    const model = createRendererParityTerminal({ cols: 20, rows: 6 })
    const { terminal: pane } = createRendererParityTerminal({ cols: 20, rows: 6 })
    try {
      const live = 'old output\r\n$ less log\r\n\x1b[?1049h\x1b[2J\x1b[Hpage'
      await writeToTerminal(model.terminal, live)
      await writeToTerminal(pane, live)

      await replayInto(pane, model, true)
      await writeToTerminal(pane, '\x1b[?1049l\x1b[J$ next')

      expect([0, 1, 2].map((index) => row(pane, index))).toEqual([
        'old output',
        '$ less log',
        '$ next'
      ])
    } finally {
      model.terminal.dispose()
      pane.dispose()
    }
  })

  // The payload's own ?1049h on an alt pane banks the app's Kitty flags for the shell (#25852).
  it.each([
    ['full frame', false],
    ['skipped frame', true]
  ])(
    'leaves the shell without kitty flags after the app exits: %s',
    async (_name, skipAltFrame) => {
      const model = createRendererParityTerminal({ cols: 20, rows: 4 })
      const { terminal: pane } = createRendererParityTerminal({ cols: 20, rows: 4 })
      try {
        const live = '$ app\r\n\x1b[?1049h\x1b[>25uframe'
        await writeToTerminal(model.terminal, live)
        await writeToTerminal(pane, live)

        const writes = buildMainModelSnapshotReplayWrites(
          { ...buildParityMainBufferSnapshot(model, 1), frameRestoreAnsi: '\x1b[0m\x1b[?1049h' },
          { skipAltFrame, paneOnAlternateScreen: true }
        )
        for (const write of writes) {
          await writeToTerminal(pane, write)
        }
        await writeToTerminal(pane, '\x1b[<u\x1b[?1049l')

        const replies: string[] = []
        pane.onData((reply) => replies.push(reply))
        await writeToTerminal(pane, '\x1b[?u')
        expect(replies).toEqual(['\x1b[?0u'])
        expect(row(pane, 0)).toBe('$ app')
      } finally {
        model.terminal.dispose()
        pane.dispose()
      }
    }
  )

  // xterm parses later, so its parsed buffer misses a switch that is still queued (#25852).
  it.each([
    ['app still open', '', '\x1b[<u\x1b[?1049l'],
    ['app exit missed', '\x1b[<u\x1b[?1049l', '']
  ])(
    'returns to a clean shell when the app entry is unparsed: %s',
    async (_name, missedOutput, laterOutput) => {
      const model = createRendererParityTerminal({ cols: 20, rows: 4 })
      const { terminal: pane } = createRendererParityTerminal({ cols: 20, rows: 4 })
      try {
        const entry = '\x1b[?1049h\x1b[>25uframe'
        await writeToTerminal(model.terminal, `$ app\r\n${entry}${missedOutput}`)
        await writeToTerminal(pane, '$ app\r\n')

        pane.write(entry)
        for (const write of buildMainModelSnapshotReplayWrites(
          buildParityMainBufferSnapshot(model, 1),
          { paneOnAlternateScreen: isTerminalOnAlternateScreen(pane) }
        )) {
          pane.write(write)
        }
        const replies: string[] = []
        pane.onData((reply) => replies.push(reply))
        await writeToTerminal(pane, `${laterOutput}\x1b[?u`)

        expect(pane.buffer.active.type).toBe('normal')
        expect(replies).toEqual(['\x1b[?0u'])
        expect(row(pane, 0)).toBe('$ app')
      } finally {
        model.terminal.dispose()
        pane.dispose()
      }
    }
  )

  it('keeps retained shell history when a requested snapshot dropped its normal-buffer prefix', async () => {
    const { terminal: pane } = createRendererParityTerminal({ cols: 20, rows: 4 })
    try {
      await writeToTerminal(pane, '$ shell-history\r\n\x1b[?1049h\x1b[>25uold-app')
      const writes = buildMainModelSnapshotReplayWrites(
        {
          data: '\x1b[?1049h\x1b[2J\x1b[Hnew-app',
          carriesNormalBuffer: false,
          droppedScrollbackAnsi: true
        },
        { paneOnAlternateScreen: true }
      )
      for (const write of writes) {
        await writeToTerminal(pane, write)
      }
      expect(row(pane, 0)).toBe('new-app')
      await writeToTerminal(pane, '\x1b[<u\x1b[?1049l')
      const replies: string[] = []
      pane.onData((reply) => replies.push(reply))
      await writeToTerminal(pane, '\x1b[?u')
      expect(replies).toEqual(['\x1b[?0u'])
      expect(row(pane, 0)).toBe('$ shell-history')
    } finally {
      pane.dispose()
    }
  })
})

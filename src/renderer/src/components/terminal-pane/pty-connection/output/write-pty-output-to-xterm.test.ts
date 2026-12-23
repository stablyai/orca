import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { getTerminalOutputMaxQueueChars } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import { createDiscardedPixelSizeQueryResponder } from '../../emulation/terminal-capability-replies'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { stub8x16PixelCell } from '../test-fixtures/pty-connection-test-pixel-cell'
import { bindWritePtyOutputToXterm } from './write-pty-output-to-xterm'

const BSU = '\x1b[?2026h'
const ESU = '\x1b[?2026l'

function createVisiblePane({ nativeWindows }: { nativeWindows: boolean }) {
  const writes: string[] = []
  const replies: string[] = []
  const terminal = {
    cols: 80,
    rows: 30,
    element: undefined,
    buffer: { active: { type: 'alternate', cursorY: 0, baseY: 0, viewportY: 0 } },
    refresh: () => {},
    write: (data: string, callback?: () => void) => {
      writes.push(data)
      callback?.()
    }
  }
  stub8x16PixelCell(terminal)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: writePtyOutputToXterm reads only these fields for a local, idle, visible pane.
  const session = {
    pane: { terminal },
    transport: { getPtyId: () => 'pty-1' },
    transportStreamGeneration: 1,
    idleCursorReset: { processOutput: (data: string) => data },
    kittyKeyboardModes: { scan: () => {} },
    inputEchoDelay: { pendingInputAt: null, samples: [] },
    resetHiddenOutputRestoreIfPtyChanged: () => {},
    shouldProtectNativeWindowsSynchronizedOutput: nativeWindows,
    synchronizedForegroundOutputActive: false,
    synchronizedForegroundMarkerTail: '',
    synchronizedForegroundFrameInteractive: false,
    synchronizedForegroundInteractivePresentPending: false,
    synchronizedForegroundFrameTogglesCursor: false,
    lastTerminalInputAt: Number.NEGATIVE_INFINITY,
    scheduleForegroundGridDriftCheck: () => {},
    shouldForceForegroundRenderRefresh: () => ({ refresh: false, inPlaceRewrite: false }),
    shouldRefreshForegroundSynchronously: () => false,
    isLatencySensitiveForegroundOutput: () => false,
    streamPosition: { invalidate: () => {} },
    markHiddenOutputRestoreAfterGap: () => false,
    respondToDiscardedPixelSizeQueries: createDiscardedPixelSizeQueryResponder(
      terminal,
      (reply) => void replies.push(reply)
    )
  } as unknown as ConnectPanePtySession
  bindWritePtyOutputToXterm(session)
  return { write: (data: string) => session.writePtyOutputToXterm(data, true), writes, replies }
}

const createNativeWindowsPane = () => createVisiblePane({ nativeWindows: true })

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  // Why: the output scheduler is module-global; a drain timer left under fake timers would block the next test's drains.
  vi.runAllTimers()
  vi.useRealTimers()
})

// Guards #52839: on native Windows ConPTY, a 20fps DEC 2026 animation froze ~0.5-1s per paint, then jumped.
describe('native Windows synchronized-output frames', () => {
  it('paints a complete frame without cursor toggles at once', () => {
    const { write, writes } = createNativeWindowsPane()
    write(`${BSU}\x1b[1;1H${'.'.repeat(8000)}\x1b[30;3H${ESU}`)
    vi.advanceTimersByTime(0)

    expect(writes.join('')).toContain(`\x1b[30;3H${ESU}`)
  })

  it('paints a frame without cursor toggles at its end marker, even when ConPTY splits it', () => {
    const { write, writes } = createNativeWindowsPane()
    // Claude Code's default fullscreen frame: rows, then the final cursor placement, no ?25h/?25l.
    write(`${BSU}\x1b[1;1H${'.'.repeat(8000)}`)
    write(`\x1b[2;1H${'.'.repeat(4000)}\x1b[30;3H${ESU}`)
    vi.advanceTimersByTime(0)

    expect(writes.join('')).toContain(`\x1b[30;3H${ESU}`)
  })

  it('keeps waiting for the cursor restore when a frame toggles the cursor, even split across chunks', () => {
    const { write, writes } = createNativeWindowsPane()
    // Codex-style frame whose ?25l is split by the ConPTY read boundary (#4669).
    write(`${BSU}\x1b[1;1H${'.'.repeat(8000)}\x1b[?2`)
    write(`5l\x1b[2;1H${'.'.repeat(4000)}${ESU}`)
    vi.advanceTimersByTime(0)
    expect(writes.join('')).not.toContain(ESU)

    vi.advanceTimersByTime(1000)
    expect(writes.join('')).toContain(ESU)
  })

  it('releases a cursor-free frame that opens in the same chunk its predecessor closes', () => {
    const { write, writes } = createNativeWindowsPane()
    write(`${BSU}\x1b[?25lfirst`)
    write(`${ESU}${BSU}second`)
    write(` frame${ESU}`)
    vi.advanceTimersByTime(0)

    expect(writes.join('')).toBe(`${BSU}\x1b[?25lfirst${ESU}${BSU}second frame${ESU}`)
  })

  it('releases cursor-free frames when only the bytes outside them toggle the cursor', () => {
    const { write, writes } = createNativeWindowsPane()
    const hide = '\x1b[?25l'
    const chunks = [`${hide}${BSU}first`, `${ESU}${hide}${BSU}second${ESU}${hide}`]
    chunks.forEach(write)
    vi.advanceTimersByTime(0)

    expect(writes.join('')).toBe(chunks.join(''))
  })

  it('paints a cursor-toggle frame once the next synchronized frame starts', () => {
    const { write, writes } = createNativeWindowsPane()
    const frame = (n: number) => `${BSU}\x1b[?25l\x1b[1;1Hspinner ${n}\x1b[?25h${ESU}`
    write(frame(1))
    vi.advanceTimersByTime(80)
    expect(writes).toEqual([])

    write(frame(2))
    vi.advanceTimersByTime(0)
    expect(writes.join('')).toContain('spinner 1')
    expect(writes.join('')).not.toContain('spinner 2')

    vi.advanceTimersByTime(80)
    write(frame(3))
    vi.advanceTimersByTime(0)
    expect(writes.join('')).toContain('spinner 2')
  })

  it('keeps a 40-frame cursor-toggle spinner animating instead of holding frames', () => {
    const { write, writes } = createNativeWindowsPane()
    const frame = (n: number) => `${BSU}\x1b[?25l\x1b[1;1Hspinner ${n}\x1b[?25h${ESU}`
    for (let n = 1; n <= 40; n += 1) {
      write(frame(n))
      vi.advanceTimersByTime(0)
      if (n > 1) {
        expect(writes.join('')).toContain(`spinner ${n - 1}`)
      }
      expect(writes.join('')).not.toContain(`spinner ${n}`)
      vi.advanceTimersByTime(80)
    }

    vi.advanceTimersByTime(1000)
    expect(writes.join('')).toContain('spinner 40')
  })

  it('still waits for a post-frame cursor restore until that restore arrives', () => {
    const { write, writes } = createNativeWindowsPane()
    // Codex-style frame: transient show inside the frame, real restore later (#4669).
    write(`${BSU}\x1b[?25l\x1b[10;8H\x1b[?25h${ESU}`)
    vi.advanceTimersByTime(500)
    expect(writes).toEqual([])

    write('\x1b[?25l\x1b[13;4H\x1b[?25h')
    vi.advanceTimersByTime(0)
    expect(writes.join('')).toContain('\x1b[13;4H\x1b[?25h')
  })

  it('keeps a pre-frame restore with the held frame instead of exposing its transient cursor show', () => {
    const { write, writes } = createNativeWindowsPane()
    const frameA = `${BSU}\x1b[?25l\x1b[10;8Hframe A\x1b[?25h${ESU}`
    const restore = '\x1b[?25l\x1b[13;4H\x1b[?25h'
    const frameB = `${BSU}\x1b[?25l\x1b[1;1Hframe B\x1b[?25h${ESU}`
    write(frameA)
    vi.advanceTimersByTime(80)
    expect(writes).toEqual([])

    // Main can merge the late restore with the next frame in one delivery.
    write(`${restore}${frameB}`)
    vi.advanceTimersByTime(30)

    expect(writes).toEqual([`${BSU}\x1b[?25l\x1b[10;8Hframe A${ESU}${restore}`])
    expect(writes.join('')).not.toContain('frame B')
  })

  it('keeps a split pre-frame restore with the held frame', () => {
    const { write, writes } = createNativeWindowsPane()
    const frameA = `${BSU}\x1b[?25l\x1b[10;8Hframe A\x1b[?25h${ESU}`
    const restore = '\x1b[?25l\x1b[13;4H\x1b[?25h'
    const frameB = `${BSU}\x1b[?25l\x1b[1;1Hframe B\x1b[?25h${ESU}`
    write(frameA)
    vi.advanceTimersByTime(80)
    write('\x1b[?25l\x1b[13;')
    vi.advanceTimersByTime(30)
    expect(writes).toEqual([])

    write(`4H\x1b[?25h${frameB}`)
    vi.advanceTimersByTime(30)

    expect(writes).toEqual([`${BSU}\x1b[?25l\x1b[10;8Hframe A${ESU}${restore}`])
    expect(writes.join('')).not.toContain('frame B')
  })

  it('bounds the superseding flush at the foreground size guard and preserves byte order and delivery credits', () => {
    const frameA = (marker: string) => `${BSU}\x1b[?25l\x1b[10;8H${marker}\x1b[?25h${ESU}`
    const frameB = `${BSU}\x1b[?25l\x1b[1;1Hframe B\x1b[?25h${ESU}`
    const sendDeliveries = (
      write: (data: string) => void,
      chunks: string[],
      completed: number[]
    ): void => {
      chunks.forEach((chunk, index) => {
        deliverTerminalDataWithDeferredCredit(
          () => completed.push(index + 1),
          () => write(chunk)
        )
      })
      deliverTerminalDataWithDeferredCredit(
        () => completed.push(chunks.length + 1),
        () => write(frameB)
      )
    }

    // Above the 256 KiB guard: a held frame plus 18 sixteen-KiB chunks stays off the synchronous path.
    {
      const { write, writes } = createNativeWindowsPane()
      const completed: number[] = []
      deliverTerminalDataWithDeferredCredit(
        () => completed.push(0),
        () => write(frameA('frame A'))
      )
      const chunks = Array.from({ length: 18 }, (_, index) => {
        const marker = `chunk ${index}:`
        return `${marker}${'x'.repeat(16 * 1024 - marker.length)}`
      })
      sendDeliveries(write, chunks, completed)

      expect(writes).toEqual([])
      expect(completed).toEqual([])
      vi.advanceTimersByTime(1000)
      vi.advanceTimersByTime(500)

      expect(completed).toEqual(Array.from({ length: 20 }, (_, index) => index))
      const output = writes.join('')
      const markers = ['frame A', ...chunks.map((_, index) => `chunk ${index}:`), 'frame B']
      let previousIndex = -1
      for (const marker of markers) {
        const markerIndex = output.indexOf(marker, previousIndex + 1)
        expect(markerIndex).toBeGreaterThan(previousIndex)
        previousIndex = markerIndex
      }
    }

    // At the guard: the same held-frame shape flushes synchronously and credits only what it painted.
    {
      const { write, writes } = createNativeWindowsPane()
      const completed: number[] = []
      deliverTerminalDataWithDeferredCredit(
        () => completed.push(0),
        () => write(frameA('frame A'))
      )
      const chunks = Array.from({ length: 15 }, (_, index) => {
        const marker = `chunk ${index}:`
        return `${marker}${'x'.repeat(16 * 1024 - marker.length)}`
      })
      sendDeliveries(write, chunks, completed)

      expect(writes.length).toBeGreaterThan(0)
      expect(writes.join('')).not.toContain('frame B')
      expect(completed).toEqual(Array.from({ length: chunks.length + 1 }, (_, index) => index))
      vi.advanceTimersByTime(1000)
      vi.advanceTimersByTime(500)
      expect(completed).toEqual(Array.from({ length: chunks.length + 2 }, (_, index) => index))
      expect(writes.join('')).toContain('frame B')
    }
  })

  it('waits for restoration when an unmatched end precedes a complete frame', () => {
    const { write, writes } = createNativeWindowsPane()
    const chunk = `${ESU}${BSU}new frame${ESU}`
    write(chunk)
    vi.advanceTimersByTime(0)
    expect(writes).toEqual([])

    const restore = '\x1b[?25l\x1b[1;1H\x1b[?25h'
    write(restore)
    vi.advanceTimersByTime(0)
    expect(writes.join('')).toBe(chunk + restore)
  })
})

describe('visible pane backlog overflow', () => {
  it('answers pixel-size queries in the chunks the overflow drops before xterm parses them', () => {
    const { write, writes, replies } = createVisiblePane({ nativeWindows: false })
    write('\x1b[14t')
    write('x'.repeat(getTerminalOutputMaxQueueChars()))

    expect(replies).toEqual(['\x1b[4;480;640t'])
    vi.advanceTimersByTime(0)
    expect(writes.join('')).not.toContain('\x1b[14t')
  })
})

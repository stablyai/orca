import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  it('preserves split Kitty previews when the synchronized frame exceeds the queue cap', () => {
    const { write, writes } = createNativeWindowsPane()
    const image = '\x1b_Ga=T,f=100,m=1;'
    const part = `${'A'.repeat(4096)}\x1b\\\x1b_Gm=1;`
    const preview = `${image + part.repeat(180)}AAAA\x1b\\\x1b_Gm=0;AAAA\x1b\\`
    const frame = `${BSU}\x1b[?25l${preview.repeat(3)}${ESU}`
    for (let offset = 0; offset < frame.length; offset += 64 * 1024) {
      write(frame.slice(offset, offset + 64 * 1024))
    }
    vi.runAllTimers()

    const received = writes.join('')
    expect(received.length).toBe(frame.length)
    expect(received).toBe(frame)
  })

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

// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  flushTerminalOutput,
  writeTerminalOutput
} from '../terminal-output/pane-terminal-output-scheduler'
import {
  discardTerminalOutput,
  hasQueuedTerminalOutput
} from '../terminal-output/pane-terminal-output-queue-registry'
import { installCompletedFramePresent } from './terminal-completed-frame-present'

const OPEN = '\x1b[?2026h\x1b[H'
const CLOSE = '\x1b[?2026l'
const CLEAR = '\x1b[2J'

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom has no canvas; xterm only calls measureText on this stub.
    { measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

/** A TUI showing "frame 0", with "frame 1" finished but its paint lost, and "frame 2" finished and unpainted. */
async function tuiThatLostAPaint({ wheel = true } = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const timeline = { currentTime: 0 }
  Object.defineProperty(document, 'timeline', { value: timeline, configurable: true })
  const terminal = new Terminal({ cols: 40, rows: 4 })
  terminal.open(container)
  installCompletedFramePresent(terminal, () => true)
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  await write(`\x1b[?1049h${OPEN}frame 0${CLOSE}`)
  await new Promise(requestAnimationFrame)

  // From here only `timeline` moves: xterm gets no animation frame to paint in.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(performance, 'now').mockReturnValue(performance.now())
  if (wheel) {
    terminal.element?.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }))
  }
  await write(`${OPEN}frame 1${CLOSE}`)
  await write(`${OPEN}frame 2`)
  timeline.currentTime += 16
  await write(CLOSE)
  return {
    terminal,
    write,
    nextDisplayFrame: () => void (timeline.currentTime += 16),
    shown: () => container.querySelector('.xterm-rows')?.textContent?.trim()
  }
}

it('shows each finished frame before the next one replaces it', async () => {
  const tui = await tuiThatLostAPaint()
  expect(tui.shown()).toBe('frame 0')

  await tui.write(`${OPEN}frame 3`)
  expect(tui.shown()).toBe('frame 2')

  // At most one early paint per display frame.
  await tui.write(CLOSE)
  await tui.write(`${OPEN}frame 4`)
  expect(tui.shown()).toBe('frame 2')

  tui.nextDisplayFrame()
  await tui.write(CLOSE)
  await tui.write(`${OPEN}frame 5`)
  expect(tui.shown()).toBe('frame 4')
  tui.terminal.dispose()
})

it('leaves output that nobody is scrolling on the normal paint path', async () => {
  const tui = await tuiThatLostAPaint({ wheel: false })
  await tui.write(`${OPEN}frame 3`)
  expect(tui.shown()).toBe('frame 0')
  tui.terminal.dispose()
})

it.each([
  ['cleared in its own write', [CLEAR, `${OPEN}frame 3`]],
  ['cleared in the write that opens the next frame', [`${CLEAR}${OPEN}frame 3`]],
  ['cleared before a close that ends no frame', [`${CLEAR}${CLOSE}`, `${OPEN}frame 3`]],
  ['cleared between a close and an open', [`${CLEAR}${CLOSE}${CLEAR}${OPEN}frame 3`]],
  [
    'cleared before a marker split across writes',
    [`${CLEAR}\x1b[?2026`, `h${OPEN}frame 3${CLOSE}${CLEAR}${OPEN}`]
  ]
])('never shows a screen the app %s', async (_when, writes) => {
  const tui = await tuiThatLostAPaint()
  for (const data of writes) {
    await tui.write(data)
    expect(tui.shown()).toBe('frame 0')
  }
  tui.terminal.dispose()
})

it.each([
  ['in the closing write', [`${CLOSE}${CLEAR}`, `${OPEN}frame 4`]],
  ['between a close and an open', [`${CLOSE}${CLEAR}${OPEN}frame 4`]],
  ['before reopening under another spelling', [`${CLOSE}${CLEAR}\x1b[?25;2026h${CLOSE}${OPEN}`]],
  ['after a close split across writes', ['\x1b[?20', `26l${CLEAR}${OPEN}frame 4`]],
  [
    'after a split close, before two more frames',
    ['\x1b[?2026', `l${CLEAR}${OPEN}frame 4${CLOSE}${OPEN}frame 5`]
  ]
])('never shows a clear that follows a finished frame %s', async (_where, writes) => {
  const tui = await tuiThatLostAPaint()
  await tui.write(`${OPEN}frame 3`)
  tui.nextDisplayFrame()
  for (const data of writes) {
    await tui.write(data)
    expect(tui.shown()).toBe('frame 2')
  }
  tui.terminal.dispose()
})

it('lets only the first frame to open follow the finished one', async () => {
  const tui = await tuiThatLostAPaint()
  await tui.write(`${OPEN}frame 3`)
  await tui.write(CLOSE)
  // A soft reset ends the frame without a close marker; a later display frame lifts the paint limit.
  tui.terminal.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
    tui.nextDisplayFrame()
    return false
  })
  await tui.write(`${OPEN}${CLEAR}\x1b[!p\x1b[?25;2026h`)
  expect(tui.shown()).toBe('frame 2')
  tui.terminal.dispose()
})

it('waits for output the scheduler still holds while xterm parses inside its write', async () => {
  const tui = await tuiThatLostAPaint()
  // The close marker straddles the 16 KB cut, so the scheduler sends a shorter first part.
  const body = 'x'.repeat(16_380 - OPEN.length)
  writeTerminalOutput(tui.terminal, `${OPEN}${body}${CLOSE}`, { foreground: false })
  tui.terminal.input('k')
  flushTerminalOutput(tui.terminal, { maxChars: 1 })

  expect(tui.terminal.modes.synchronizedOutputMode).toBe(true)
  expect(tui.shown()).toBe('frame 0')

  discardTerminalOutput(tui.terminal)
  expect(hasQueuedTerminalOutput(tui.terminal)).toBe(false)
  tui.terminal.dispose()
})

it('waits when a direct write follows the queued one that opens a frame', async () => {
  const tui = await tuiThatLostAPaint()
  writeTerminalOutput(tui.terminal, `${OPEN}frame 3`, { foreground: false })
  tui.terminal.input('k')
  writeTerminalOutput(tui.terminal, CLOSE, { foreground: true, latencySensitive: true })
  expect(tui.shown()).toBe('frame 0')
  expect(hasQueuedTerminalOutput(tui.terminal)).toBe(false)
  tui.terminal.dispose()
})

it('never shows a cleared screen when the user clears the terminal', async () => {
  const tui = await tuiThatLostAPaint()
  tui.terminal.clear()
  await tui.write(`${OPEN}frame 3`)
  expect(tui.shown()).toBe('frame 0')
  tui.terminal.dispose()
})

it('adds no paints while output floods in during a scroll', async () => {
  const tui = await tuiThatLostAPaint()
  await tui.write(`${OPEN}flood${CLOSE}`.repeat(4))
  tui.nextDisplayFrame()
  await tui.write(`${OPEN}frame 3`)
  expect(tui.shown()).toBe('frame 0')
  tui.terminal.dispose()
})

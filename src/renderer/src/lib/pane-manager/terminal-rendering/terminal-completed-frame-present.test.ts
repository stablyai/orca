// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  flushTerminalOutput,
  writeTerminalOutput
} from '../terminal-output/pane-terminal-output-scheduler'
import { installCompletedFramePresent } from './terminal-completed-frame-present'

const OPEN = '\x1b[?2026h\x1b[H'
const CLOSE = '\x1b[?2026l'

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

async function openFullscreenTui() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const timeline = { currentTime: 0 }
  Object.defineProperty(document, 'timeline', { value: timeline, configurable: true })
  const terminal = new Terminal({ cols: 40, rows: 4 })
  terminal.open(container)
  installCompletedFramePresent(terminal, () => true)
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  await write('\x1b[?1049h')
  await new Promise(requestAnimationFrame)
  // From here display frames pass only through `timeline`, and xterm never gets one to paint in.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  return {
    terminal,
    timeline,
    write,
    wheel: () => terminal.element?.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 })),
    shown: () => container.querySelector('.xterm-rows')?.textContent
  }
}

async function losePaintDuringFrame(tui: Awaited<ReturnType<typeof openFullscreenTui>>) {
  await tui.write(`${OPEN}frame one${CLOSE}`)
  await tui.write(`${OPEN}frame two`)
  tui.timeline.currentTime += 16
  await tui.write(CLOSE)
}

it('shows finished frames before the next opens once wheel scrolling has lost a paint', async () => {
  const tui = await openFullscreenTui()
  tui.wheel()
  await losePaintDuringFrame(tui)
  expect(tui.shown()).not.toContain('frame')

  await tui.write(`${OPEN}frame three`)
  expect(tui.shown()).toContain('frame two')
  expect(tui.shown()).not.toContain('frame three')

  // One early paint per display frame.
  await tui.write(`${CLOSE}${OPEN}frame four`)
  expect(tui.shown()).toContain('frame two')
  tui.terminal.dispose()
})

it('leaves output that nobody is scrolling on the normal paint path', async () => {
  const tui = await openFullscreenTui()
  await losePaintDuringFrame(tui)
  await tui.write(`${OPEN}frame three`)
  expect(tui.shown()).not.toContain('frame')
  tui.terminal.dispose()
})

it.each([
  ['the screen was cleared after the frame closed', ['\x1b[2J', `${OPEN}frame three`]],
  ['it was cleared in the write that opens the next one', [`\x1b[2J${OPEN}frame three`]],
  ['it was cleared before a close that ends no frame', [`\x1b[2J${CLOSE}`, `${OPEN}frame three`]],
  [
    'a clear shares a write with part of the marker',
    ['\x1b[2J\x1b[?2026', `h${CLOSE}${OPEN}three`]
  ],
  ['the write carries further frames', [`${OPEN}frame three${CLOSE}${OPEN}frame four`]]
])('keeps the last painted screen when %s', async (_reason, writes) => {
  const tui = await openFullscreenTui()
  tui.wheel()
  await losePaintDuringFrame(tui)
  const before = tui.shown()
  for (const data of writes) {
    await tui.write(data)
  }
  expect(tui.shown()).toBe(before)
  tui.terminal.dispose()
})

it('waits for output the scheduler still holds while xterm parses inside its write', async () => {
  const tui = await openFullscreenTui()
  tui.wheel()
  await losePaintDuringFrame(tui)
  const before = tui.shown()
  // The close marker straddles the 16 KB cut, so the scheduler sends a shorter first part.
  const body = 'x'.repeat(16_380 - OPEN.length)
  writeTerminalOutput(tui.terminal, `${OPEN}${body}${CLOSE}`, { foreground: false })
  tui.terminal.input('k')
  flushTerminalOutput(tui.terminal, { maxChars: 1 })

  expect(tui.terminal.modes.synchronizedOutputMode).toBe(true)
  expect(tui.shown()).toBe(before)
  tui.terminal.dispose()
})

it('adds no paints while output floods in during a scroll', async () => {
  const tui = await openFullscreenTui()
  tui.wheel()
  await losePaintDuringFrame(tui)
  await tui.write(`${OPEN}flood${CLOSE}`.repeat(4))
  tui.timeline.currentTime += 16

  await tui.write(`${OPEN}frame three`)
  expect(tui.shown()).not.toMatch(/frame|flood/)
  tui.terminal.dispose()
})

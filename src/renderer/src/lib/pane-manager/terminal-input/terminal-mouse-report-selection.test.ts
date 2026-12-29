// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// #18865: guards Orca's xterm change that keeps copy working over an app that tracks the mouse.
const LEFT = 0
const RIGHT = 2
const NO_BUTTON = 3
const WHEEL = 4
const RELEASE = 0
const PRESS = 1
const MOVE = 32

let terminal: Terminal
let emitted: string[]

function write(data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

function reportMouse(button: number, action: number): void {
  const mouse = Reflect.get(Reflect.get(terminal, '_core'), '_mouseService')
  mouse._triggerMouseEvent({
    col: 3,
    row: 4,
    x: 0,
    y: 0,
    ctrl: false,
    alt: false,
    shift: false,
    button,
    action
  })
}

function rightClickWordAtRowStart(): void {
  const selection = Reflect.get(Reflect.get(terminal, '_core'), '_selectionService')
  vi.spyOn(selection._mouseCoordsService, 'getCoords').mockImplementation(() => [1, 1])
  selection.rightClickSelect(new MouseEvent('contextmenu', { button: RIGHT }))
}

beforeEach(async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm's DOM renderer only calls measureText on this context.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 10 })
  } as unknown as CanvasRenderingContext2D)
  const container = document.createElement('div')
  document.body.appendChild(container)
  terminal = new Terminal({ cols: 80, rows: 24 })
  terminal.open(container)
  emitted = []
  terminal.onData((data) => emitted.push(data))
  await write('hello world')
})

afterEach(() => {
  terminal.dispose()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('keeps a selection through hover, right-click and repeated mouse modes until a left press, wheel or typing', async () => {
  await write('\x1b[?1003h\x1b[?1006h')
  terminal.select(0, 0, 11)

  reportMouse(NO_BUTTON, MOVE)
  reportMouse(RIGHT, PRESS)
  reportMouse(RIGHT, RELEASE)
  expect(emitted).toEqual(['\x1b[<35;4;5M', '\x1b[<2;4;5M', '\x1b[<2;4;5m'])
  expect(terminal.getSelection()).toBe('hello world')

  // After idle a TUI can answer the first hover by setting its mouse modes again.
  await write('\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h')
  expect(terminal.getSelection()).toBe('hello world')

  reportMouse(LEFT, PRESS)
  expect(terminal.hasSelection()).toBe(false)

  terminal.select(0, 0, 11)
  reportMouse(WHEEL, PRESS)
  expect(emitted.at(-1)).toBe('\x1b[<65;4;5M')
  expect(terminal.hasSelection()).toBe(false)

  terminal.select(0, 0, 11)
  terminal.input('x')
  expect(terminal.hasSelection()).toBe(false)
})

it('clears on a binary mouse press after the app repeats button tracking', async () => {
  const binary: string[] = []
  terminal.onBinary((data) => binary.push(data))
  await write('\x1b[?1002h')
  terminal.select(0, 0, 11)
  await write('\x1b[?1002h')
  expect(terminal.getSelection()).toBe('hello world')

  reportMouse(LEFT, PRESS)
  expect(binary).toEqual(['\x1b[M $%'])
  expect(terminal.hasSelection()).toBe(false)
})

it('clears a word picked by right-click on the next mouse report', async () => {
  await write('\x1b[?1003h\x1b[?1006h\r\x1b[Kalpha')
  rightClickWordAtRowStart()
  expect(terminal.getSelection()).toBe('alpha')

  reportMouse(NO_BUTTON, MOVE)
  expect(terminal.hasSelection()).toBe(false)

  await write('\rinternational')
  rightClickWordAtRowStart()
  expect(terminal.getSelection()).toBe('international')

  terminal.selectAll()
  reportMouse(RIGHT, PRESS)
  expect(terminal.hasSelection()).toBe(true)
})

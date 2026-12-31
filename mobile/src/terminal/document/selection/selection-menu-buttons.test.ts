// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { attachTermObservers } from '../engine/term-observers'
import { startSelectionMenuButtons } from './selection-menu-buttons'
import { syncSelectionHandleToViewportPoint } from './selection-overlay'

const frames: FrameRequestCallback[] = []
let term: Terminal

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  // xterm measures text as it opens, and happy-dom's canvases have no 2D context.
  vi.stubGlobal('OffscreenCanvas', undefined)
  const context: CanvasRenderingContext2D = Object.create(null)
  context.measureText = () => Object.assign(Object.create(null), { width: 10 })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
})

afterEach(() => {
  term.dispose()
  frames.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// The phone's terminal at 10 columns by 4 rows, with 10 px square cells.
async function openPhone(output: string) {
  term = new Terminal({ cols: 10, rows: 4, scrollback: 20, allowProposedApi: true })
  term.open(document.body)
  const posted: Record<string, unknown>[] = []
  const scope = createTerminalDocumentScope({
    postToHost: (message) => posted.push(message),
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: 40 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is xterm's own, except that `getCell` takes back the cell xterm allocated.
  scope.term = term as unknown as TerminalDocumentTerminal
  Object.assign(scope.term._core!._renderService!.dimensions!.css.cell, { width: 10, height: 10 })
  const part = () => document.createElement('div')
  Object.assign(scope, { selectionOverlay: part(), handleStart: part(), handleEnd: part() })
  Object.assign(scope, { selMenu: part(), btnCopy: part(), btnSelAll: part(), selMode: 'select' })
  startSelectionMenuButtons(scope)
  attachTermObservers(scope)
  const write = (data: string) => new Promise<void>((done) => term.write(data, done))
  await write(output)
  return {
    scope,
    write,
    selectAll: () => scope.btnSelAll!.click(),
    copy: () => {
      scope.btnCopy!.click()
      return posted.findLast(({ type }) => type === 'selection')?.text
    }
  }
}

it('copies output that arrives after Select all, without the empty rows below it', async () => {
  const phone = await openPhone('one\r\n')
  phone.selectAll()
  await phone.write('\r\n你好你好你好\r\n$ \u3000\r\n\r\n')
  expect(phone.copy()).toBe('one\n\n你好你好你好\n$ \u3000')
  // Windows browsers join rows with CRLF.
  vi.spyOn(term, 'getSelection').mockReturnValue('one\r\n\r\n$ \r\n\r\n')
  expect(phone.copy()).toBe('one\r\n\r\n$ ')
})

it.each(['start', 'end'])('keeps empty rows once the %s handle is dragged', async (handle) => {
  const phone = await openPhone('one')
  phone.selectAll()
  const [x, y] = handle === 'start' ? [5, 5] : [95, 35]
  expect(syncSelectionHandleToViewportPoint(phone.scope, handle, x, y)).toBe(true)
  expect(phone.copy()).toBe('one\n\n\n')
})

it('drops empty rows after a deleted row fixes the Select all range', async () => {
  const phone = await openPhone('gone\r\nkept')
  phone.selectAll()
  await phone.write('\x1b[H\x1b[M\x1b[4Hlate')
  frames.splice(0).forEach((run) => run(0))
  expect(phone.copy()).toBe('kept')
})

it('cancels instead of copying when nothing was printed', async () => {
  const phone = await openPhone('')
  phone.selectAll()
  expect([phone.copy(), phone.scope.sel]).toEqual([undefined, null])
})

// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { resolveTerminalFileTapFailure } from '../../../files/session-documents/mobile-file-tap-fallback'
import { dispatchTerminalWebViewNotification } from '../../webview/terminal-webview-notification-dispatch'
import { notifyTerminalSurfaceTap } from './surface-tap'
import { handleMsg } from '../host-bridge/host-message-router'
import { startTapDispatch, stopTapDispatch } from './tap-dispatch'

let term: Terminal | undefined

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', undefined)
  const context: CanvasRenderingContext2D = Object.create(null)
  context.measureText = () => Object.assign(Object.create(null), { width: 10 })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
})

afterEach(() => {
  term?.dispose()
  term = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function openPhone(output: string, cols = 60) {
  const terminal = new Terminal({ cols, rows: 4, scrollback: 20, allowProposedApi: true })
  term = terminal
  terminal.open(document.body)
  const posted: Record<string, unknown>[] = []
  const scope = createTerminalDocumentScope({
    postToHost: (message) => posted.push(message),
    viewportRect: () => ({ left: 0, top: 0, width: cols * 10, height: 40 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is xterm's own, except that `getCell` takes back the cell xterm allocated.
  scope.term = terminal as unknown as TerminalDocumentTerminal
  Object.assign(scope.term._core!._renderService!.dimensions!.css.cell, { width: 10, height: 10 })
  await new Promise<void>((done) => terminal.write(output, done))
  return {
    scope,
    posted,
    tapColumn: (col: number, focusKeyboard = true) => {
      posted.length = 0
      notifyTerminalSurfaceTap(scope, col * 10 + 5, 5, focusKeyboard)
      return [...posted]
    }
  }
}

it.each([
  ['file:///demo/report.md。', '/demo/report.md。', [22, 23]],
  ['file:///demo/report.md，', '/demo/report.md，', [22, 23]],
  ['file:///demo/my%20report.md。', '/demo/my report.md。', [27, 28]]
])(
  'emits a guess-only file tap when tapping the trailing prose mark of %s',
  async (uri, expectedPath, markCols) => {
    const phone = await openPhone(uri)
    for (const markCol of markCols) {
      expect(phone.tapColumn(markCol)).toEqual([
        {
          type: 'terminal-file-tap',
          candidates: [{ pathText: expectedPath, line: null, column: null }],
          fallback: { type: 'tap', guessOnly: true }
        }
      ])
    }
  }
)

it('preserves a guess-only TUI click fallback when tapping a trailing prose mark with mouse tracking', async () => {
  const phone = await openPhone('\x1b[?1000h\x1b[?1006hfile:///demo/report.md。')
  phone.scope.sgrMouseMode = true
  phone.scope.mouseEncodingKnown = true
  expect(phone.tapColumn(22, false)).toEqual([
    {
      type: 'terminal-file-tap',
      candidates: [{ pathText: '/demo/report.md。', line: null, column: null }],
      fallback: { type: 'click', bytes: '\x1b[<0;23;1M\x1b[<0;23;1m', guessOnly: true }
    }
  ])
})

it('still treats prose beside a path as a plain terminal tap', async () => {
  const phone = await openPhone('src/a.ts note')
  expect(phone.tapColumn(10)).toEqual([{ type: 'terminal-tap' }])
})

it('does not probe a trailing prose mark immediately after an OSC 8 hyperlink', async () => {
  const phone = await openPhone(
    '\x1b]8;;https://example.com\x07file:///demo/report.md\x1b]8;;\x07。'
  )
  expect(phone.tapColumn(22)).toEqual([{ type: 'terminal-tap' }])
})

it('suppresses probe error toasts on guess-only taps even when mouse click encoding has no fallback bytes', async () => {
  const prefix = ' '.repeat(80)
  const phone = await openPhone(`\x1b[?1000h${prefix}file:///demo/report.md。`, 120)
  phone.scope.mouseEncodingKnown = true
  const messages = phone.tapColumn(102, false)
  expect(messages).toEqual([
    {
      type: 'terminal-file-tap',
      candidates: [{ pathText: '/demo/report.md。', line: null, column: null }],
      fallback: { type: 'none', guessOnly: true }
    }
  ])

  const onFileTap = vi.fn()
  dispatchTerminalWebViewNotification(messages[0], {
    onFileTap,
    reportEngineError: vi.fn()
  })
  const fallback = onFileTap.mock.calls[0]?.[1]
  expect(fallback).toEqual({ type: 'none', guessOnly: true })

  const onFallbackTap = vi.fn()
  const onFallbackClick = vi.fn()
  const onReportFailure = vi.fn()
  resolveTerminalFileTapFailure({
    failure: { kind: 'failed', pathText: '/demo/report.md。', message: 'EACCES' },
    fallback,
    tapStartedAtMs: 1_000,
    nowMs: 1_050,
    onFallbackTap,
    onFallbackClick,
    onReportFailure
  })
  expect(onFallbackTap).not.toHaveBeenCalled()
  expect(onFallbackClick).not.toHaveBeenCalled()
  expect(onReportFailure).not.toHaveBeenCalled()
})

it.each(['scroll-to-bottom', 'held second touch'])(
  'delivers the original iOS TUI click exactly once after %s',
  async (interruption) => {
    const { scope, posted } = await openPhone('\x1b[?1000h\x1b[?1006ha b')
    scope.surface = document.body
    scope.sgrMouseMode = true
    scope.mouseEncodingKnown = true
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
    vi.useFakeTimers()
    startTapDispatch(scope)
    function touch(type: string, x: number) {
      const point = { identifier: 1, clientX: x, clientY: 5 }
      document.body.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          touches: type === 'touchstart' ? [point] : [],
          changedTouches: [point]
        })
      )
    }
    try {
      touch('touchstart', 5)
      touch('touchend', 5)
      if (interruption === 'scroll-to-bottom') {
        handleMsg(scope, { type: 'scroll-to-bottom' })
      } else {
        touch('touchstart', 24)
        vi.advanceTimersByTime(300)
        touch('touchend', 24)
      }
      vi.advanceTimersByTime(500)
      expect(posted).toEqual([
        { type: 'terminal-input', bytes: '\x1b[<0;1;1M\x1b[<0;1;1m', click: true }
      ])
    } finally {
      stopTapDispatch(scope)
      vi.useRealTimers()
    }
  }
)

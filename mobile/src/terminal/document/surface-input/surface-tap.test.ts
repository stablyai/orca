import { describe, expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { notifyTerminalSurfaceTap } from './surface-tap'

const noop = () => {}

function createTapScope(options: {
  mouseTrackingMode: string
  mouseEncodingKnown: boolean
  sgrMouseMode?: boolean
}) {
  const posted: Record<string, unknown>[] = []
  const scope = createTerminalDocumentScope({
    postToHost: (msg) => {
      posted.push(msg)
    },
    viewportRect: () => ({ left: 0, top: 0, width: 800, height: 480 })
  })
  scope.mouseEncodingKnown = options.mouseEncodingKnown
  scope.sgrMouseMode = options.sgrMouseMode ?? false
  const term: TerminalDocumentTerminal = {
    cols: 80,
    rows: 24,
    modes: { mouseTrackingMode: options.mouseTrackingMode },
    _core: { _renderService: { dimensions: { css: { cell: { width: 10, height: 20 } } } } },
    options: {
      theme: {},
      minimumContrastRatio: 1,
      fontSize: 12,
      fontFamily: 'monospace',
      fontWeight: '400',
      fontWeightBold: '700',
      lineHeight: 1.2,
      scrollback: 1000
    },
    unicode: { register: noop, versions: ['11'], activeVersion: '11' },
    buffer: {
      active: {
        length: 24,
        viewportY: 0,
        baseY: 0,
        cursorY: 0,
        type: 'alternate',
        getLine: () => ({
          length: 80,
          isWrapped: false,
          translateToString: () => '(ctrl+o to expand)'
        })
      }
    },
    write: noop,
    open: noop,
    scrollToLine: noop,
    clear: noop,
    reset: noop,
    selectAll: noop,
    select: noop,
    clearSelection: noop,
    attachCustomKeyEventHandler: noop,
    onData: () => ({}),
    resize: noop,
    refresh: noop,
    dispose: noop,
    loadAddon: noop,
    scrollToBottom: noop,
    scrollLines: noop
  }
  scope.term = term
  return { scope, posted }
}

describe('notifyTerminalSurfaceTap', () => {
  it('suppresses terminal-tap when a mouse-tracking TUI with proven encoding consumes a touch tap', () => {
    const { scope, posted } = createTapScope({
      mouseTrackingMode: 'any',
      mouseEncodingKnown: true,
      sgrMouseMode: true
    })

    notifyTerminalSurfaceTap(scope, 40, 60, true)

    expect(posted).toEqual([
      { type: 'terminal-input', bytes: '\x1b[<0;5;4M\x1b[<0;5;4m', click: true }
    ])
  })

  it('still emits terminal-tap when mouse tracking encoding is unproven', () => {
    const { scope, posted } = createTapScope({
      mouseTrackingMode: 'any',
      mouseEncodingKnown: false
    })

    notifyTerminalSurfaceTap(scope, 40, 60, true)

    expect(posted).toEqual([{ type: 'terminal-tap' }])
  })

  it('still emits terminal-tap when mouse tracking is disabled', () => {
    const { scope, posted } = createTapScope({
      mouseTrackingMode: 'none',
      mouseEncodingKnown: false
    })

    notifyTerminalSurfaceTap(scope, 40, 60, true)

    expect(posted).toEqual([{ type: 'terminal-tap' }])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { afterQueuedWrites, enqueueWrite, pumpWrites, resetWriteQueue } from './write-queue'

const noop = () => {}

function createStubTerminal(
  write: (data: string, cb?: () => void) => void
): TerminalDocumentTerminal {
  return {
    cols: 80,
    rows: 24,
    modes: {},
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
        type: 'normal',
        getLine: () => undefined
      }
    },
    write,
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
}

function withStalledRaf(run: (advanceNow: (ms: number) => void) => void) {
  vi.useFakeTimers()
  const [origDoc, origRaf, origCancelRaf, origPerfNow] = [
    globalThis.document,
    globalThis.requestAnimationFrame,
    globalThis.cancelAnimationFrame,
    performance.now
  ]
  try {
    let fakeNow = 0
    performance.now = () => fakeNow
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { visibilityState: 'visible' }
    })
    globalThis.requestAnimationFrame = () => 1
    globalThis.cancelAnimationFrame = noop
    run((ms) => {
      fakeNow += ms
    })
  } finally {
    performance.now = origPerfNow
    Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc })
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCancelRaf
    vi.useRealTimers()
  }
}

describe('write-queue slicing and frame-yield invariants', () => {
  it('preserves byte order, boundary draining state, and timer fallback when rAF stalls', () => {
    withStalledRaf((advanceNow) => {
      const scope = createTerminalDocumentScope()
      const received: string[] = []
      const events: string[] = []
      scope.ready = true
      scope.everReady = true
      scope.term = createStubTerminal((data, cb) => {
        received.push(data)
        events.push(`write:${data.length}`)
        advanceNow(10)
        cb?.()
      })

      const large = `${'a'.repeat(20_000)}${'b'.repeat(20_000)}`
      enqueueWrite(scope, large)
      afterQueuedWrites(scope, () => {
        expect(scope.writesDraining).toBe(false)
        events.push('after-large')
      })
      enqueueWrite(scope, 'tail')
      afterQueuedWrites(scope, () => events.push('after-tail'))
      pumpWrites(scope, scope.terminalGeneration)

      expect(received).toHaveLength(1)
      vi.advanceTimersByTime(200)
      expect(received.join('')).toBe(`${large}tail`)
      expect(events).toEqual([
        'write:16384',
        'write:16384',
        'write:7232',
        'after-large',
        'write:4',
        'after-tail'
      ])

      // Resetting mid-yield clears writesDraining so future writes do not wedge.
      received.length = 0
      enqueueWrite(scope, 'x'.repeat(20_000))
      pumpWrites(scope, scope.terminalGeneration)
      expect(received).toHaveLength(1)
      resetWriteQueue(scope)
      expect(scope.writesDraining).toBe(false)
      enqueueWrite(scope, 'fresh')
      pumpWrites(scope, scope.terminalGeneration)
      expect(received).toEqual(['x'.repeat(16_384), 'fresh'])

      // Hidden replay (pendingTerm) drains without yielding across frames.
      received.length = 0
      scope.pendingTerm = scope.term
      enqueueWrite(scope, 'r'.repeat(40_000))
      pumpWrites(scope, scope.terminalGeneration)
      expect(received.map((chunk) => chunk.length)).toEqual([16_384, 16_384, 7_232])
    })
  })
})

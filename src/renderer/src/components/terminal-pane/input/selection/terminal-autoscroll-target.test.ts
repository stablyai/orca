// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it } from 'vitest'
import type { MiddleClickAutoscrollScrollTarget } from '@/hooks/app-commands/middle-click-autoscroll'
import {
  getTerminalScrollIntentKind,
  markTerminalFollowOutput
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { resolveXtermAutoscrollTarget } from './terminal-autoscroll-target'

const ROWS = 5
const LINE_HEIGHT_PX = 20

async function makeRealTerminal(): Promise<{
  terminal: Terminal
  scrollTarget: MiddleClickAutoscrollScrollTarget
  stepByLines: (deltaLines: number) => void
}> {
  const terminal = new Terminal({ rows: ROWS, cols: 10, scrollback: 100 })
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\r\n')
  await new Promise<void>((resolve) => terminal.write(lines, resolve))
  // element is only assigned by open(), which needs a real canvas; attach the metrics
  // element the adapter converts with (5 rows * 20px) instead. scrollLines stays real.
  const element = document.createElement('div')
  document.body.appendChild(element)
  Object.defineProperty(terminal, 'element', { value: element, configurable: true })
  Object.defineProperty(element, 'clientHeight', {
    value: ROWS * LINE_HEIGHT_PX,
    configurable: true
  })
  const resolved = resolveXtermAutoscrollTarget(terminal)
  if (!resolved) {
    throw new Error('expected an autoscroll target')
  }
  const { scrollTarget } = resolved
  return {
    terminal,
    scrollTarget,
    // Mirrors the session loop: each write is computed from a fresh read, so writes are
    // incremental deltas rather than absolute positions from the anchor.
    stepByLines: (deltaLines) =>
      scrollTarget.write({
        scrollLeft: 0,
        scrollTop: scrollTarget.read().scrollTop + deltaLines * LINE_HEIGHT_PX
      })
  }
}

describe('xterm autoscroll target', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('prefers the xterm 6 scrollable element over the unused viewport element', () => {
    const element = document.createElement('div')
    element.className = 'xterm terminal'
    const viewport = document.createElement('div')
    viewport.className = 'xterm-viewport'
    const scrollable = document.createElement('div')
    scrollable.className = 'xterm-scrollable-element'
    element.append(viewport, scrollable)
    document.body.appendChild(element)
    const terminal = {
      element,
      rows: ROWS,
      buffer: { active: { viewportY: 0, baseY: 0 } },
      scrollLines: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub only exercises element resolution, never buffer or scrollLines.
    const resolved = resolveXtermAutoscrollTarget(terminal as never)
    expect(resolved?.element).toBe(scrollable)
    expect(resolved?.element).not.toBe(viewport)
  })

  // Public Terminal.scrollLines throws "This API only accepts integers" on fractional input,
  // so these calls only pass if the adapter accumulates fractions and emits only integers.
  it('accumulates quarter-line deltas into single-line moves without hitting the integer API error', async () => {
    const { terminal, stepByLines } = await makeRealTerminal()
    try {
      const bottom = terminal.buffer.active.baseY
      expect(bottom).toBeGreaterThan(10)
      expect(terminal.buffer.active.viewportY).toBe(bottom)

      for (let step = 1; step <= 3; step++) {
        stepByLines(-0.25)
        expect(terminal.buffer.active.viewportY, `quarter step ${step} must not move yet`).toBe(
          bottom
        )
      }
      stepByLines(-0.25)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)

      for (let step = 1; step <= 3; step++) {
        stepByLines(0.25)
        expect(
          terminal.buffer.active.viewportY,
          `quarter step back ${step} must not move yet`
        ).toBe(bottom - 1)
      }
      stepByLines(0.25)
      expect(terminal.buffer.active.viewportY).toBe(bottom)
    } finally {
      terminal.dispose()
    }
  })

  it('discards the remainder an emitted scroll strands at the edge, so reversal starts clean', async () => {
    const { terminal, stepByLines } = await makeRealTerminal()
    try {
      const bottom = terminal.buffer.active.baseY
      stepByLines(-1)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)
      stepByLines(0.75)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)
      stepByLines(1)
      expect(terminal.buffer.active.viewportY).toBe(bottom)

      for (let step = 1; step <= 3; step++) {
        stepByLines(-0.25)
        expect(terminal.buffer.active.viewportY, `reversal quarter ${step} must not move yet`).toBe(
          bottom
        )
      }
      stepByLines(-0.25)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)

      stepByLines(-100)
      expect(terminal.buffer.active.viewportY).toBe(0)
      stepByLines(1)
      stepByLines(-0.75)
      expect(terminal.buffer.active.viewportY).toBe(1)
      stepByLines(-1)
      expect(terminal.buffer.active.viewportY).toBe(0)

      for (let step = 1; step <= 3; step++) {
        stepByLines(0.25)
        expect(
          terminal.buffer.active.viewportY,
          `top reversal quarter ${step} must not move yet`
        ).toBe(0)
      }
      stepByLines(0.25)
      expect(terminal.buffer.active.viewportY).toBe(1)
    } finally {
      terminal.dispose()
    }
  })

  // Stored intent must track autoscroll emits: a stale followOutput makes a later
  // enforceTerminalCurrentScrollIntent snap the viewport back to the bottom.
  it('syncs stored scroll intent after emitting scrollLines', async () => {
    const { terminal, stepByLines } = await makeRealTerminal()
    try {
      const bottom = terminal.buffer.active.baseY
      markTerminalFollowOutput(terminal)
      expect(getTerminalScrollIntentKind(terminal)).toBe('followOutput')

      stepByLines(-1)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)
      expect(getTerminalScrollIntentKind(terminal)).toBe('pinnedViewport')

      stepByLines(1)
      expect(terminal.buffer.active.viewportY).toBe(bottom)
      expect(getTerminalScrollIntentKind(terminal)).toBe('followOutput')
    } finally {
      terminal.dispose()
    }
  })

  it('clamps at the scrollback edges and discards blocked-direction remainders', async () => {
    const { terminal, stepByLines } = await makeRealTerminal()
    try {
      const bottom = terminal.buffer.active.baseY
      stepByLines(5)
      expect(terminal.buffer.active.viewportY).toBe(bottom)

      // Blocked downward fractions are discarded, not carried into a delayed jump.
      stepByLines(0.25)
      stepByLines(0.25)
      stepByLines(-0.25)
      expect(terminal.buffer.active.viewportY).toBe(bottom)
      stepByLines(-0.25)
      stepByLines(-0.25)
      stepByLines(-0.25)
      expect(terminal.buffer.active.viewportY).toBe(bottom - 1)

      stepByLines(-100)
      expect(terminal.buffer.active.viewportY).toBe(0)
      stepByLines(-0.25)
      stepByLines(-0.25)
      stepByLines(0.25)
      expect(terminal.buffer.active.viewportY).toBe(0)
    } finally {
      terminal.dispose()
    }
  })
})

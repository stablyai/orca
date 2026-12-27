// @vitest-environment happy-dom
// Perf contract (PR #56356): steady row resizes (streaming growth, pane-width drags) must not rescan
// rows for Mermaid diagrams unless some MermaidBlock switched what it shows since the row's last count.

import { describe, expect, it, vi } from 'vitest'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import { createMermaidRowSizeTracker } from './native-chat-mermaid-row-sizes'

const ROWS = 200
const RESIZE_FRAMES = 30

describe('native-chat Mermaid row size tracker perf contract', () => {
  it('scans a row once per diagram view change, not once per resize', () => {
    const tracker = createMermaidRowSizeTracker()
    const rows = Array.from({ length: ROWS }, () => {
      const element = document.createElement('div')
      element.innerHTML = '<div class="mermaid-block"><svg></svg></div>'
      return element
    })
    const scans = rows.map((element) => vi.spyOn(element, 'querySelectorAll'))
    const totalScans = (): number => scans.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
    const resizeEveryRow = (): void => {
      rows.forEach((element, index) => tracker.noteMeasurement(index, element, true))
    }

    resizeEveryRow()
    expect(totalScans()).toBe(ROWS)

    for (let frame = 0; frame < RESIZE_FRAMES; frame++) {
      resizeEveryRow()
    }
    expect(totalScans()).toBe(ROWS)

    bumpMermaidViewEpoch()
    for (let frame = 0; frame < RESIZE_FRAMES; frame++) {
      resizeEveryRow()
    }
    expect(totalScans()).toBe(2 * ROWS)
  })
})

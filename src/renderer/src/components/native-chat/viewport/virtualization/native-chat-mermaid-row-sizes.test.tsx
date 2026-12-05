// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import MermaidBlock from '@/components/editor/diagrams/MermaidBlock'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import { createMermaidRowSizeTracker } from './native-chat-mermaid-row-sizes'

const SVG_NS = 'http://www.w3.org/2000/svg'

function row(diagrams: number, { sourceFallbacks = 0, nestedIcons = 0 } = {}): HTMLElement {
  const element = document.createElement('div')
  for (let i = 0; i < diagrams; i++) {
    const block = document.createElement('div')
    block.className = 'mermaid-block'
    const svg = block.appendChild(document.createElementNS(SVG_NS, 'svg'))
    for (let j = 0; j < nestedIcons; j++) {
      svg.appendChild(document.createElementNS(SVG_NS, 'svg'))
    }
    element.appendChild(block)
  }
  for (let i = 0; i < sourceFallbacks; i++) {
    const source = document.createElement('pre')
    source.textContent = 'graph TD; A-->B'
    element.appendChild(source)
  }
  return element
}

describe('createMermaidRowSizeTracker', () => {
  it('flags a row only from the resize that changes its diagram count until its next resize', () => {
    const tracker = createMermaidRowSizeTracker()
    const changed = (): boolean[] => ['a', 'b', 'c'].map((key) => tracker.diagramCountChanged(key))
    tracker.noteMeasurement('a', row(0, { sourceFallbacks: 1 }), true)
    tracker.noteMeasurement('b', row(0, { sourceFallbacks: 1 }), true)
    tracker.noteMeasurement('c', row(1), true)
    expect(changed()).toEqual([false, false, false])

    bumpMermaidViewEpoch()
    tracker.noteMeasurement('a', row(1), true)
    // Icon shapes nest SVGs inside a drawn diagram; they are not additional diagrams.
    tracker.noteMeasurement('c', row(1, { nestedIcons: 2 }), true)
    expect(changed()).toEqual([true, false, false])

    tracker.noteMeasurement('a', row(1), false)
    expect(tracker.diagramCountChanged('a')).toBe(true)
    tracker.noteMeasurement('a', row(1), true)
    expect(tracker.diagramCountChanged('a')).toBe(false)
  })

  it('compares a remounted row against the count the list last sized', () => {
    const tracker = createMermaidRowSizeTracker()
    tracker.noteMeasurement('row', row(1), true)
    // A remount with no cached size (theme switch, LRU eviction) shows source text, shrinking the row; then the diagram regrows it. Both must be absorbed.
    const source = 'graph TD; A-->B'
    const { container } = render(
      <MermaidBlock
        content={source}
        isDark={false}
        renderEnabled={false}
        pendingContent={<pre>{source}</pre>}
      />
    )
    tracker.noteMeasurement('row', container, true)
    expect(tracker.diagramCountChanged('row')).toBe(true)
    bumpMermaidViewEpoch()
    tracker.noteMeasurement('row', row(1), true)
    expect(tracker.diagramCountChanged('row')).toBe(true)
  })
})

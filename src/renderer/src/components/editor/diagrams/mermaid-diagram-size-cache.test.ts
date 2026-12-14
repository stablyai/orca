// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'orca.mermaid.peleDiagramSizes'

describe('mermaid-diagram-size-cache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    window.localStorage.clear()
  })

  it('persists sizes per source across reloads while ignoring corrupt stored entries', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        ['corrupt-missing-dims'],
        ['bad-zero', 0, 120],
        ['bad-neg', 200, -5],
        [123, 200, 100]
      ])
    )
    window.localStorage.setItem('orca.mermaid.diagramSizes', '[]')

    const mod = await import('./mermaid-diagram-size-cache')
    const diagram = 'flowchart LR\n  A --> B'

    expect(mod.readMermaidDiagramSize(diagram)).toBeNull()
    expect(window.localStorage.getItem('orca.mermaid.diagramSizes')).toBeNull()

    mod.rememberMermaidDiagramSize(diagram, { width: 0, height: 40 })
    expect(mod.readMermaidDiagramSize(diagram)).toBeNull()
    mod.rememberMermaidDiagramSize(diagram, { width: 708, height: 1040 })
    expect(mod.readMermaidDiagramSize(diagram)).toEqual({ width: 708, height: 1040 })

    vi.runAllTimers()

    vi.resetModules()
    const reloaded = await import('./mermaid-diagram-size-cache')
    expect(reloaded.readMermaidDiagramSize(diagram)).toEqual({ width: 708, height: 1040 })
  })

  it('never sizes a different source from another diagram entry', async () => {
    const mod = await import('./mermaid-diagram-size-cache')
    mod.rememberMermaidDiagramSize('graph TD; A-->B', { width: 400, height: 220 })

    expect(mod.readMermaidDiagramSize('graph TD; A-->C')).toBeNull()
    expect(mod.readMermaidDiagramSize('graph TD; A-->B ')).toBeNull()
  })

  it('starts empty when stored sizes are not valid JSON', async () => {
    window.localStorage.setItem(STORAGE_KEY, '{not json')
    const mod = await import('./mermaid-diagram-size-cache')

    expect(mod.readMermaidDiagramSize('graph TD; A-->B')).toBeNull()
  })
})

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MermaidDiagramSize } from './mermaid-diagram-size-cache'

const STORAGE_KEY = 'orca.mermaid.diagramSizes'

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

  it('remembers positive finite viewBox dimensions and ignores malformed or non-positive ones', async () => {
    const mod = await import('./mermaid-diagram-size-cache')
    const sizeFromSvg = (svg: string): MermaidDiagramSize | null => {
      mod.rememberMermaidDiagramSize(svg, false, svg)
      return mod.readMermaidDiagramSize(svg, false)
    }

    expect(sizeFromSvg('<svg id="m1" viewBox="0 0 866.5 617.25"></svg>')).toEqual({
      width: 866.5,
      height: 617.25
    })
    expect(sizeFromSvg('<svg viewBox="0,0,374,544"></svg>')).toEqual({ width: 374, height: 544 })
    expect(sizeFromSvg('<svg width="400" height="300"></svg>')).toBeNull()
    expect(sizeFromSvg('<svg viewBox="0 0 0 300"></svg>')).toBeNull()
    expect(sizeFromSvg('<svg viewBox="0 0 400 -10"></svg>')).toBeNull()
    expect(sizeFromSvg('<svg viewBox="0 0 NaN 300"></svg>')).toBeNull()
  })

  it('persists sizes per source and theme across reloads while ignoring corrupt stored entries', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        ['corrupt-missing-dims'],
        ['dark:bad-zero', 0, 120],
        ['dark:bad-neg', 200, -5],
        [123, 200, 100]
      ])
    )

    const mod = await import('./mermaid-diagram-size-cache')
    const diagram = 'flowchart LR\n  A --> B'

    expect(mod.readMermaidDiagramSize(diagram, true)).toBeNull()

    mod.rememberMermaidDiagramSize(diagram, true, '<svg viewBox="0 0 708 1040"></svg>')
    mod.rememberMermaidDiagramSize(diagram, false, '<svg viewBox="0 0 710 1042"></svg>')

    expect(mod.readMermaidDiagramSize(diagram, true)).toEqual({ width: 708, height: 1040 })
    expect(mod.readMermaidDiagramSize(diagram, false)).toEqual({ width: 710, height: 1042 })

    vi.runAllTimers()

    vi.resetModules()
    const reloaded = await import('./mermaid-diagram-size-cache')
    expect(reloaded.readMermaidDiagramSize(diagram, true)).toEqual({ width: 708, height: 1040 })
    expect(reloaded.readMermaidDiagramSize(diagram, false)).toEqual({ width: 710, height: 1042 })
  })

  it('never sizes a different source from another diagram entry', async () => {
    const mod = await import('./mermaid-diagram-size-cache')
    mod.rememberMermaidDiagramSize('graph TD; A-->B', false, '<svg viewBox="0 0 400 220"></svg>')

    expect(mod.readMermaidDiagramSize('graph TD; A-->C', false)).toBeNull()
    expect(mod.readMermaidDiagramSize('graph TD; A-->B ', false)).toBeNull()
  })

  it('starts empty when stored sizes are not valid JSON', async () => {
    window.localStorage.setItem(STORAGE_KEY, '{not json')
    const mod = await import('./mermaid-diagram-size-cache')

    expect(mod.readMermaidDiagramSize('graph TD; A-->B', false)).toBeNull()
  })
})

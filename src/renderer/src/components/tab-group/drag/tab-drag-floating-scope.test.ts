import { afterEach, describe, expect, it, vi } from 'vitest'
import { tabDropCrossesFloatingPanel } from './tab-drag-floating-scope'

const groups = [
  { id: 'main', worktreeId: 'wt-1', activeTabId: 'a', tabOrder: ['a', 'b'] },
  { id: 'float', worktreeId: 'wt-1', activeTabId: 'c', tabOrder: ['c'], floating: true as const }
]

function stubPanel(ariaHidden: 'true' | 'false'): void {
  vi.stubGlobal('document', {
    querySelector: vi.fn(() => ({
      getAttribute: () => ariaHidden,
      getBoundingClientRect: () => ({ left: 100, top: 100, right: 500, bottom: 400 })
    }))
  })
}

function crosses(sourceGroupId: string, targetGroupId: string): boolean {
  return tabDropCrossesFloatingPanel({
    groups,
    worktreeId: 'wt-1',
    sourceGroupId,
    targetGroupId,
    pointer: { x: 200, y: 200 }
  })
}

describe('tabDropCrossesFloatingPanel', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rejects drops between the floating group and the main layout', () => {
    stubPanel('true')
    expect(crosses('main', 'float')).toBe(true)
    expect(crosses('float', 'main')).toBe(true)
  })

  it('rejects a main-layout drop released over the open floating panel', () => {
    stubPanel('false')
    expect(crosses('main', 'main')).toBe(true)
    expect(crosses('float', 'float')).toBe(false)
  })

  it('keeps main-layout drops when the floating panel is hidden', () => {
    stubPanel('true')
    expect(crosses('main', 'main')).toBe(false)
  })
})

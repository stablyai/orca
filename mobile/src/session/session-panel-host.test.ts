import { describe, expect, it } from 'vitest'
import { resolvePanelAction } from './session-panel-host'

describe('resolvePanelAction', () => {
  it('always pushes bot Items to the full detail pane while keeping other panels dockable', () => {
    expect(resolvePanelAction({ canDock: true, tapped: 'items', current: null })).toEqual({
      kind: 'push',
      panel: 'items'
    })
    expect(resolvePanelAction({ canDock: true, tapped: 'files', current: null })).toEqual({
      kind: 'dock',
      next: 'files'
    })
    expect(resolvePanelAction({ canDock: true, tapped: 'sourceControl', current: null })).toEqual({
      kind: 'dock',
      next: 'sourceControl'
    })
    expect(resolvePanelAction({ canDock: true, tapped: 'pr', current: null })).toEqual({
      kind: 'dock',
      next: 'pr'
    })
  })
})

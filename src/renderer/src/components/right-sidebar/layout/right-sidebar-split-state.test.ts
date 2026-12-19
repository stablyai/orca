import { describe, expect, it } from 'vitest'
import {
  clampRightSidebarSplitRatio,
  parseRightSidebarSecondaryTab
} from '../../../../../shared/ui-chrome/right-sidebar-split'
import { parseWindowChromeUIState } from '../../../../../shared/ui-chrome/window-chrome-ui-state'
import { pluginPanelNotShownReason } from '../../plugins/view/plugin-view-shown'
import {
  pickDefaultSecondaryTab,
  resolveCloseRightSidebarSplit,
  resolveRightSidebarSecondaryEffectiveTab,
  resolveRightSidebarSplitDrop
} from './right-sidebar-split-state'

const SAMPLE_ITEMS = [
  { id: 'explorer' as const },
  { id: 'source-control' as const },
  { id: 'vault' as const },
  { id: 'plugin:acme.monitor/panel' as const }
]

describe('right-sidebar split invariants', () => {
  it('never renders a duplicate, hidden, or single-tab secondary panel', () => {
    expect(
      resolveRightSidebarSecondaryEffectiveTab({
        secondaryTab: 'explorer',
        primaryEffectiveTab: 'explorer',
        visibleItems: SAMPLE_ITEMS
      })
    ).toBeNull()

    expect(
      resolveRightSidebarSecondaryEffectiveTab({
        secondaryTab: 'ports',
        primaryEffectiveTab: 'explorer',
        visibleItems: SAMPLE_ITEMS
      })
    ).toBeNull()

    expect(
      resolveRightSidebarSecondaryEffectiveTab({
        secondaryTab: 'source-control',
        primaryEffectiveTab: 'explorer',
        visibleItems: [{ id: 'explorer' }]
      })
    ).toBeNull()

    expect(
      resolveRightSidebarSecondaryEffectiveTab({
        secondaryTab: 'plugin:acme.monitor/panel',
        primaryEffectiveTab: 'explorer',
        visibleItems: SAMPLE_ITEMS
      })
    ).toBe('plugin:acme.monitor/panel')
  })

  it('resolves drag-to-split, swap, self-drop no-op, and close transitions', () => {
    expect(
      resolveRightSidebarSplitDrop({
        primaryTab: 'explorer',
        secondaryTab: null,
        draggedTab: 'explorer',
        targetSlot: 'bottom'
      })
    ).toBeNull()

    expect(
      resolveRightSidebarSplitDrop({
        primaryTab: 'vault',
        secondaryTab: null,
        draggedTab: 'explorer',
        targetSlot: 'bottom'
      })
    ).toEqual({ primaryTab: 'vault', secondaryTab: 'explorer' })

    expect(
      resolveRightSidebarSplitDrop({
        primaryTab: 'vault',
        secondaryTab: 'explorer',
        draggedTab: 'vault',
        targetSlot: 'bottom'
      })
    ).toEqual({ primaryTab: 'explorer', secondaryTab: 'vault' })

    expect(
      resolveRightSidebarSplitDrop({
        primaryTab: 'vault',
        secondaryTab: 'explorer',
        draggedTab: 'source-control',
        targetSlot: 'top'
      })
    ).toEqual({ primaryTab: 'source-control', secondaryTab: 'explorer' })

    expect(resolveCloseRightSidebarSplit('vault', 'explorer', 'bottom')).toEqual({
      primaryTab: 'vault',
      secondaryTab: null
    })
    expect(resolveCloseRightSidebarSplit('vault', 'explorer', 'top')).toEqual({
      primaryTab: 'explorer',
      secondaryTab: null
    })
  })

  it('picks a non-duplicate default partner tab when splitting', () => {
    expect(pickDefaultSecondaryTab('vault', SAMPLE_ITEMS)).toBe('explorer')
    expect(pickDefaultSecondaryTab('explorer', SAMPLE_ITEMS)).toBe('source-control')
    expect(pickDefaultSecondaryTab('explorer', [{ id: 'explorer' }])).toBeNull()
  })

  it('sanitizes persisted split ratio and secondary tab across window chrome parsing', () => {
    expect(clampRightSidebarSplitRatio(0.05)).toBe(0.2)
    expect(clampRightSidebarSplitRatio(0.95)).toBe(0.8)
    expect(clampRightSidebarSplitRatio(Number.NaN)).toBeUndefined()

    expect(parseRightSidebarSecondaryTab(null)).toBeNull()
    expect(parseRightSidebarSecondaryTab('search')).toBeUndefined()
    expect(parseRightSidebarSecondaryTab('not-a-tab')).toBeUndefined()
    expect(parseRightSidebarSecondaryTab('plugin:acme.monitor/panel')).toBe(
      'plugin:acme.monitor/panel'
    )

    expect(
      parseWindowChromeUIState({
        rightSidebarTab: 'vault',
        rightSidebarSecondaryTab: 'explorer',
        rightSidebarSplitRatio: 0.42
      })
    ).toEqual({
      rightSidebarTab: 'vault',
      rightSidebarSecondaryTab: 'explorer',
      rightSidebarSplitRatio: 0.42
    })
  })

  it('recognizes plugin panels displayed in the lower split slot', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarEffectiveTab: 'explorer',
          rightSidebarSecondaryEffectiveTab: 'plugin:acme.monitor/panel'
        },
        'plugin:acme.monitor/panel'
      )
    ).toBeNull()

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarEffectiveTab: 'explorer',
          rightSidebarSecondaryEffectiveTab: null
        },
        'plugin:acme.monitor/panel'
      )
    ).toBe('the right sidebar shows another tab')
  })
})

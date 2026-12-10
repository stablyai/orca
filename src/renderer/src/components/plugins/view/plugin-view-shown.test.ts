import { describe, expect, it } from 'vitest'
import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import { pluginPanelNotShownReason } from './plugin-view-shown'

const P1 = pluginPanelTabKey('local.sample', 'panel-one')

describe('pluginPanelNotShownReason', () => {
  // V-10
  it('treats the panel as not shown when stored tab matches but effective tab is another tab', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'folder:group-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: 'bot-activity'
        },
        P1
      )
    ).toBe('the right sidebar shows another tab')
  })

  // V-11
  it('treats the panel as shown when effective tab matches even if stored tab is another tab', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'folder:group-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'bot-activity',
          rightSidebarEffectiveTab: P1
        },
        P1
      )
    ).toBeNull()
  })

  // V-12
  it('falls back to stored rightSidebarTab when rightSidebarEffectiveTab is null or undefined', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: null
        },
        P1
      )
    ).toBeNull()

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: undefined
        },
        P1
      )
    ).toBeNull()

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarEffectiveTab: null
        },
        P1
      )
    ).toBe('the right sidebar shows another tab')
  })

  it('reports closed sidebar and non-workspace views before tab comparison', () => {
    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: false,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: P1
        },
        P1
      )
    ).toBe('the right sidebar is closed')

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'settings',
          activeWorktreeId: 'wt-1',
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: P1
        },
        P1
      )
    ).toBe('Orca is not showing a workspace')

    expect(
      pluginPanelNotShownReason(
        {
          activeView: 'terminal',
          activeWorktreeId: null,
          rightSidebarOpen: true,
          rightSidebarTab: P1,
          rightSidebarEffectiveTab: P1
        },
        P1
      )
    ).toBe('Orca is not showing a workspace')
  })
})

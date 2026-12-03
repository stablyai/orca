import { describe, expect, it } from 'vitest'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'

const groupHomeItems = [{ id: 'bot-activity' }, { id: 'plugin:test/panel' }] as const

describe('right sidebar effective tab', () => {
  it('leads a group home with its first tab until a tab is picked there', () => {
    // A plugin tab stored from a workspace must not take over the group home's landing tab.
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: 'plugin:test/panel',
        visibleItems: groupHomeItems,
        activeFolderWorkspaceKey: 'folder:group-1',
        rememberedFolderTab: null,
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')
  })
  it('returns to the tab picked in the group home over its first tab', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: 'bot-activity',
        visibleItems: groupHomeItems,
        activeFolderWorkspaceKey: 'folder:group-1',
        rememberedFolderTab: 'plugin:test/panel',
        leadWithFirstTab: true
      })
    ).toBe('plugin:test/panel')
  })
})

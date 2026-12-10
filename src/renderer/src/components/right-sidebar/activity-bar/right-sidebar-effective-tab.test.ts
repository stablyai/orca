import { describe, expect, it } from 'vitest'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'

const PLUGIN_ONE_TAB: ActiveRightSidebarTab = 'plugin:local.plugin-a/panel-1'
const PLUGIN_TWO_TAB: ActiveRightSidebarTab = 'plugin:local.plugin-b/panel-2'

const groupVisibleItems = [
  { id: 'bot-activity' as const },
  { id: PLUGIN_ONE_TAB },
  { id: PLUGIN_TWO_TAB }
]

const botVisibleItems = [
  { id: 'bot-activity' as const },
  { id: 'bot-connectors' as const },
  { id: 'bot-chats' as const },
  { id: 'explorer' as const },
  { id: PLUGIN_ONE_TAB },
  { id: PLUGIN_TWO_TAB }
]

describe('resolveRightSidebarEffectiveTab', () => {
  it('T-11: defaults a freshly opened group to Home even when stored tab is a plugin', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_ONE_TAB,
        visibleItems: groupVisibleItems,
        activeFolderWorkspaceKey: 'folder:group-a',
        rememberedFolderTab: null,
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')
  })

  it('T-12: returns a visible memorized plugin tab for the group', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: 'explorer',
        visibleItems: groupVisibleItems,
        activeFolderWorkspaceKey: 'folder:group-a',
        rememberedFolderTab: PLUGIN_ONE_TAB,
        leadWithFirstTab: true
      })
    ).toBe(PLUGIN_ONE_TAB)
  })

  it('T-13: defaults another group without memory to Home independently', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_ONE_TAB,
        visibleItems: groupVisibleItems,
        activeFolderWorkspaceKey: 'folder:group-b',
        rememberedFolderTab: undefined,
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')
  })

  it('T-14: falls back to Home when the memorized plugin tab is disabled', () => {
    const visibleWithoutPluginOne = [{ id: 'bot-activity' as const }, { id: PLUGIN_TWO_TAB }]
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_ONE_TAB,
        visibleItems: visibleWithoutPluginOne,
        activeFolderWorkspaceKey: 'folder:group-a',
        rememberedFolderTab: PLUGIN_ONE_TAB,
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')
  })

  it('T-15 & T-16: selects an explicitly requested plugin tab over default Home and prior memory', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_TWO_TAB,
        visibleItems: groupVisibleItems,
        activeFolderWorkspaceKey: 'folder:group-a',
        rememberedFolderTab: PLUGIN_TWO_TAB,
        leadWithFirstTab: true
      })
    ).toBe(PLUGIN_TWO_TAB)
  })

  it('T-17: ignores an invisible requested tab such as Files and falls back to Home', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: 'explorer',
        visibleItems: groupVisibleItems,
        activeFolderWorkspaceKey: 'folder:group-a',
        rememberedFolderTab: 'explorer',
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')
  })

  it('T-19: preserves single bot page effective tab resolution for fresh, memorized, and requested states', () => {
    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_ONE_TAB,
        visibleItems: botVisibleItems,
        activeFolderWorkspaceKey: 'folder:bot-a',
        rememberedFolderTab: null,
        leadWithFirstTab: true
      })
    ).toBe('bot-activity')

    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: 'explorer',
        visibleItems: botVisibleItems,
        activeFolderWorkspaceKey: 'folder:bot-a',
        rememberedFolderTab: PLUGIN_ONE_TAB,
        leadWithFirstTab: true
      })
    ).toBe(PLUGIN_ONE_TAB)

    expect(
      resolveRightSidebarEffectiveTab({
        normalizedActiveTab: PLUGIN_TWO_TAB,
        visibleItems: botVisibleItems,
        activeFolderWorkspaceKey: 'folder:bot-a',
        rememberedFolderTab: PLUGIN_TWO_TAB,
        leadWithFirstTab: true
      })
    ).toBe(PLUGIN_TWO_TAB)
  })
})

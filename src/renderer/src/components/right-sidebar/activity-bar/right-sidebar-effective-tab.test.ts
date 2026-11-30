import { describe, expect, it } from 'vitest'
import { resolveRightSidebarEffectiveTab } from './right-sidebar-effective-tab'

describe('resolveRightSidebarEffectiveTab with keepActiveTabAcrossWorkspaces', () => {
  const botPage = {
    visibleItems: [{ id: 'bot-activity' }, { id: 'bot-chats' }, { id: 'explorer' }] as const,
    activeFolderWorkspaceKey: 'folder:bot-b',
    rememberedFolderTab: 'explorer' as const,
    leadWithFirstTab: true
  }

  it('keeps the current tab over the per-workspace one only when the target shows it', () => {
    expect(resolveRightSidebarEffectiveTab({ ...botPage, normalizedActiveTab: 'bot-chats' })).toBe(
      'explorer'
    )
    expect(
      resolveRightSidebarEffectiveTab({
        ...botPage,
        normalizedActiveTab: 'bot-chats',
        keepActiveTabAcrossWorkspaces: true
      })
    ).toBe('bot-chats')
    expect(
      resolveRightSidebarEffectiveTab({
        ...botPage,
        normalizedActiveTab: 'source-control',
        keepActiveTabAcrossWorkspaces: true
      })
    ).toBe('explorer')
  })
})

import { describe, expect, it } from 'vitest'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  pickRightSidebarKeptTab,
  resolveRightSidebarEffectiveTab
} from './right-sidebar-effective-tab'

describe('keeping the right sidebar tab across workspaces', () => {
  const botPage = (rememberedFolderTab: ActiveRightSidebarTab) => ({
    visibleItems: [{ id: 'bot-activity' }, { id: 'bot-chats' }, { id: 'explorer' }] as const,
    activeFolderWorkspaceKey: 'folder:bot',
    rememberedFolderTab,
    leadWithFirstTab: true
  })

  it('keeps the tab over the per-workspace one only when the target shows it', () => {
    expect(
      resolveRightSidebarEffectiveTab({ ...botPage('explorer'), normalizedActiveTab: 'bot-chats' })
    ).toBe('explorer')
    expect(
      resolveRightSidebarEffectiveTab({
        ...botPage('explorer'),
        normalizedActiveTab: 'bot-chats',
        keptTab: 'bot-chats'
      })
    ).toBe('bot-chats')
    expect(
      resolveRightSidebarEffectiveTab({
        ...botPage('explorer'),
        normalizedActiveTab: 'source-control',
        keptTab: 'source-control'
      })
    ).toBe('explorer')
  })

  it('keeps the displayed fallback, not the hidden stored route, on the next switch', () => {
    const stored = 'source-control'
    const onBotA = resolveRightSidebarEffectiveTab({
      ...botPage('bot-chats'),
      normalizedActiveTab: stored,
      keptTab: pickRightSidebarKeptTab({
        enabled: true,
        isNewRouteRequest: false,
        normalizedActiveTab: stored,
        lastDisplayedTab: stored
      })
    })
    expect(onBotA).toBe('bot-chats')

    const onBotB = resolveRightSidebarEffectiveTab({
      ...botPage('explorer'),
      normalizedActiveTab: stored,
      keptTab: pickRightSidebarKeptTab({
        enabled: true,
        isNewRouteRequest: false,
        normalizedActiveTab: stored,
        lastDisplayedTab: onBotA
      })
    })
    expect(onBotB).toBe('bot-chats')
  })

  it('lets a new route request override the displayed tab', () => {
    expect(
      pickRightSidebarKeptTab({
        enabled: true,
        isNewRouteRequest: true,
        normalizedActiveTab: 'explorer',
        lastDisplayedTab: 'bot-chats'
      })
    ).toBe('explorer')
  })
})

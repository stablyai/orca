import { describe, expect, it } from 'vitest'
import { botSidebarDropAction, type BotSidebarDragSource } from './bot-sidebar-drop-targets'

describe('bot sidebar drop policy', () => {
  it('changes only membership when a group link is dragged', () => {
    const link: BotSidebarDragSource = { kind: 'member', entryKind: 'bot', underGroup: true }
    expect(botSidebarDropAction(link, 'leave-group')).toBe('remove-from-group')
    expect(botSidebarDropAction(link, 'group')).toBe('add-to-group')
    expect(botSidebarDropAction(link, 'folder')).toBe('blocked')
    expect(botSidebarDropAction(link, 'bot')).toBe('blocked')
    expect(botSidebarDropAction(link, 'sort')).toBe('blocked')
  })

  it("keeps a body row's folder and group moves", () => {
    const body: BotSidebarDragSource = { kind: 'entry', entryKind: 'bot', underGroup: false }
    expect(botSidebarDropAction(body, 'folder')).toBe('move-to-folder')
    expect(botSidebarDropAction(body, 'bot')).toBe('create-group')
    expect(botSidebarDropAction(body, 'group')).toBe('add-to-group')
  })
})

import { describe, expect, it } from 'vitest'
import type { TabBarItem } from './tab-bar-item-model'
import { chatTabLabel, getTabDragLabel } from './tab-bar-item-label'

function chatItem(label: string): TabBarItem {
  return {
    type: 'agent-session',
    id: 'chat',
    unifiedTabId: 'chat',
    isPinned: false,
    data: {
      id: 'chat',
      entityId: 'session',
      groupId: 'group',
      worktreeId: 'folder:bot-home',
      contentType: 'agent-session',
      label,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
  }
}

describe('chat tab fallback label', () => {
  it('names a blank unnamed chat tab New Chat and keeps any real title', () => {
    expect(chatTabLabel('')).toBe('New Chat')
    expect(chatTabLabel('  ')).toBe('New Chat')
    expect(chatTabLabel('Claude Chat')).toBe('Claude Chat')
    expect(getTabDragLabel(chatItem(''), false, null)).toBe('New Chat')
    expect(getTabDragLabel(chatItem(''), false, 'Fix login redirect')).toBe('Fix login redirect')
  })
})

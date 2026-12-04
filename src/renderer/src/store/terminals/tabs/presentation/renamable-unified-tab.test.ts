import { expect, it } from 'vitest'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { findRenamableUnifiedTab, indexRenamableUnifiedTabs } from './renamable-unified-tab'

function tab(
  partial: Partial<Tab> & Pick<Tab, 'id' | 'entityId' | 'worktreeId' | 'contentType'>
): Tab {
  return {
    groupId: 'group-1',
    label: partial.id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...partial
  }
}

it('indexRenamableUnifiedTabs matches findRenamableUnifiedTab precedence across terminals and chats', () => {
  const unifiedTabsByWorktree: Record<string, Tab[]> = {
    'wt-1': [
      tab({
        id: 'shared-id',
        entityId: 'session-1',
        worktreeId: 'wt-1',
        contentType: 'agent-session'
      }),
      tab({
        id: 'chat-only',
        entityId: 'session-2',
        worktreeId: 'wt-1',
        contentType: 'agent-session'
      }),
      tab({
        id: 'chat-dup',
        entityId: 'session-3',
        worktreeId: 'wt-1',
        contentType: 'agent-session'
      }),
      tab({ id: 'editor-1', entityId: 'file-1', worktreeId: 'wt-1', contentType: 'editor' })
    ],
    'wt-2': [
      // Terminal entityId matching an earlier agent-session id must still win.
      tab({ id: 'term-u1', entityId: 'shared-id', worktreeId: 'wt-2', contentType: 'terminal' }),
      tab({ id: 'term-u2', entityId: 'shared-id', worktreeId: 'wt-2', contentType: 'terminal' }),
      tab({
        id: 'chat-dup',
        entityId: 'session-4',
        worktreeId: 'wt-2',
        contentType: 'agent-session'
      }),
      tab({ id: 'term-only', entityId: 'term-entity', worktreeId: 'wt-2', contentType: 'terminal' })
    ]
  }

  const index = indexRenamableUnifiedTabs(unifiedTabsByWorktree)
  const queries = [
    'shared-id',
    'chat-only',
    'chat-dup',
    'term-entity',
    'term-only',
    'editor-1',
    'file-1',
    'missing'
  ]

  for (const id of queries) {
    expect(index.get(id)).toBe(findRenamableUnifiedTab(unifiedTabsByWorktree, id))
  }
  expect(index.get('shared-id')?.id).toBe('term-u1')
  expect(index.get('chat-dup')?.entityId).toBe('session-3')
  expect(index.get('editor-1')).toBeUndefined()
})

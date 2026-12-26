import { expect, it } from 'vitest'
import {
  applyChatLayout,
  captureChatLayout,
  chatLayoutKey,
  readChatLayouts
} from './workspace-chat-layouts'
import type { WorkspaceChatSplitPane } from './workspace-chat-split'

it('restores the order of the current chats, scoped to the same hosts and workspaces', () => {
  const folder: WorkspaceChatSplitPane = {
    worktreeId: 'folder:docs',
    owner: 'local',
    tabId: 'old',
    groupId: 'docs-group'
  }
  const remote: WorkspaceChatSplitPane = {
    worktreeId: 'repo',
    owner: 'ssh:dev',
    tabId: 'build',
    groupId: 'build-group'
  }
  const saved = captureChatLayout('Review', {
    layout: 'horizontal',
    panes: [remote, folder],
    dividers: { columns: [0, 0.6, 1] }
  })
  const reopened = [{ ...folder, tabId: 'new', groupId: 'new-group' }, remote]
  expect(chatLayoutKey(reopened)).toBe(chatLayoutKey([remote, folder]))
  expect(chatLayoutKey(reopened)).not.toBe(
    chatLayoutKey([folder, { ...remote, owner: 'ssh:other' }])
  )
  const [layout] = readChatLayouts(JSON.stringify([saved]), 2)
  const split = applyChatLayout(layout!, reopened)
  expect(split.panes).toEqual([remote, reopened[0]])
  expect(split.dividers?.columns).toEqual([0, 0.6, 1])
})

it('rejects duplicate panes and impossible sizes without discarding a valid layout', () => {
  const preset = { name: 'Review', layout: 'grid', order: [0, 1, 2] }
  const raw = JSON.stringify([
    { ...preset, name: 'Repeat', order: [0, 0, 2] },
    { ...preset, name: 'Overflow', order: [0, 1, 3] },
    { ...preset, name: 'Sliver', dividers: { columns: [0, 0.1, 1] } },
    { ...preset, name: 'Extra row', dividers: { rows: [0, 0.3, 0.6, 1] } },
    preset
  ])
  expect(readChatLayouts(raw, 3).map((item) => item.name)).toEqual(['Review'])
})

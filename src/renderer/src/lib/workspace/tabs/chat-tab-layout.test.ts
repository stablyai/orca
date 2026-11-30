import { expect, it } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { chatTabLayoutsSchema, projectChatTabLayouts } from './chat-tab-layout'

function chat(id: string): Tab {
  return {
    id,
    entityId: id,
    groupId: 'group',
    worktreeId: 'workspace',
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    customLabel: null,
    color: null,
    label: id,
    sortOrder: 0,
    createdAt: 0
  }
}

it('keeps surviving chats reachable when a saved split has lost its first pane', () => {
  const saved = chatTabLayoutsSchema.parse({
    workspace: [
      {
        type: 'split',
        id: 'outer',
        direction: 'horizontal',
        ratio: 0.25,
        first: { type: 'leaf', tabId: 'closed' },
        second: {
          type: 'split',
          id: 'inner',
          direction: 'vertical',
          ratio: 0.6,
          first: { type: 'leaf', tabId: 'top' },
          second: { type: 'leaf', tabId: 'bottom' }
        }
      }
    ]
  })

  const projection = projectChatTabLayouts(saved.workspace, [chat('top'), chat('bottom')])

  expect([...projection.rootByTabId]).toEqual([
    ['top', 'top'],
    ['bottom', 'top']
  ])
  expect(projection.panesByRoot.get('top')).toEqual({
    type: 'split',
    id: 'inner',
    direction: 'vertical',
    ratio: 0.6,
    first: { type: 'leaf', tabId: 'top' },
    second: { type: 'leaf', tabId: 'bottom' }
  })
})

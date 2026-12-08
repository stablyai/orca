import { expect, it } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { structuredChatTabForAgentRow } from './structured-chat-tab-index'

it('resolves a conversation address after its former tab is reused for a different chat', () => {
  const reused: Tab = {
    id: 'structured-agent-session-B',
    entityId: 'A',
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    executionHostId: 'local',
    worktreeId: 'project',
    groupId: 'group',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const reopened = { ...reused, id: 'agent-chat-tab-v1-reopened', entityId: 'B', createdAt: 2 }
  const tabs = { project: [reused, reopened] }
  expect(structuredChatTabForAgentRow(tabs, 'project', 'structured-agent-session-B', 'B')?.id).toBe(
    'agent-chat-tab-v1-reopened'
  )
  expect(
    structuredChatTabForAgentRow(tabs, 'project', 'agent-chat-tab-v1-reopened', 'A')
  ).toBeUndefined()
})

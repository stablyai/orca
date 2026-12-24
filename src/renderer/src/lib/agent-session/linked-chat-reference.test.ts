import { expect, it } from 'vitest'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { decodeLinkedChat, findLinkedChatSource } from './linked-chat-reference'

it('keeps a moved view bound to its destination host even when two hosts expose the same workspace ID', () => {
  const tab: Tab = {
    id: 'view',
    entityId: 'chat-view:view',
    contentType: 'room',
    executionHostId: 'local',
    worktreeId: 'project',
    groupId: 'right',
    label: 'Build',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  const ref = JSON.stringify({
    owner: 'runtime:build',
    source: 'project',
    session: 'run',
    id: 'source-tab',
    destination: 'project',
    destinationHost: 'local'
  })
  expect(decodeLinkedChat({ ...tab, groupId: 'bottom' }, ref)).toEqual({
    owner: 'runtime:build',
    source: 'project',
    session: 'run',
    id: 'source-tab'
  })
  expect(decodeLinkedChat({ ...tab, executionHostId: 'runtime:other' }, ref)).toBeNull()
  expect(decodeLinkedChat(tab, ref.replace('runtime:build', 'local'))).toBeNull()
  expect(decodeLinkedChat({ ...tab, id: 'unrelated' }, ref)).toBeNull()
  expect(decodeLinkedChat({ ...tab, worktreeId: 'other' }, ref)).toBeNull()
})

it('resolves only the source host when tab and session IDs also collide', () => {
  const local: Tab = {
    id: 'chat',
    entityId: 'run',
    worktreeId: 'project',
    groupId: 'group',
    executionHostId: 'local',
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    label: 'Build',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const remote: Tab = { ...local, executionHostId: 'runtime:build' }
  const source = { owner: 'runtime:build' as const, source: 'project', id: 'chat', session: 'run' }
  expect(findLinkedChatSource([local, remote], source)).toBe(remote)
  expect(findLinkedChatSource([local, { ...remote, entityId: 'other' }], source)).toBeUndefined()
})

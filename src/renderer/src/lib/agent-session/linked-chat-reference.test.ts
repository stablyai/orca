import { expect, it } from 'vitest'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { decodeLinkedChat } from './linked-chat-reference'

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
    source: 'worker',
    session: 'run',
    id: 'source-tab',
    destination: 'project',
    destinationHost: 'local'
  })
  expect(decodeLinkedChat({ ...tab, groupId: 'bottom' }, ref)).toEqual({
    owner: 'runtime:build',
    source: 'worker',
    session: 'run',
    id: 'source-tab'
  })
  expect(decodeLinkedChat({ ...tab, executionHostId: 'runtime:other' }, ref)).toBeNull()
  expect(decodeLinkedChat({ ...tab, id: 'unrelated' }, ref)).toBeNull()
  expect(decodeLinkedChat({ ...tab, worktreeId: 'other' }, ref)).toBeNull()
})

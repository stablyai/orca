import { expect, it } from 'vitest'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { HostSessionRouting } from './workspace-session-host-persistence'

const stubRouting: HostSessionRouting = {
  hostIdByWorktreeId: () => 'local',
  claims: new Map()
}

it('resends a keyed save whose acknowledgement raced another host being forgotten', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'idle' } }).acknowledge()
  const keyed = acknowledged.diffEntries('ssh:b', { activeGroupIdByWorktree: { w: 'working' } })
  // Another host skipped the same save before ssh:b answered; ssh:b applied 'working'.
  acknowledged.forget('ssh:a')
  keyed?.acknowledge()

  // The value flips back: main holds 'working', so 'idle' must be sent.
  expect(acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'idle' } }).patch).toEqual({
    fields: {},
    entries: { activeGroupIdByWorktree: { set: { w: 'idle' }, remove: [] } }
  })
})

it('a late keyed acknowledgement cannot clear a newer normalization of the same row', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  acknowledged.diff('local', { activeGroupIdByWorktree: { w: 'idle' } }).acknowledge()
  acknowledged.forgetEntries('local', { activeGroupIdByWorktree: ['w'] })
  const keyed = acknowledged.diffEntries('local', { activeGroupIdByWorktree: { w: 'working' } })!
  acknowledged.forgetEntries('local', { activeGroupIdByWorktree: ['w'] })
  keyed.acknowledge()
  expect(
    acknowledged.diff('local', { activeGroupIdByWorktree: { w: 'working' } }).patch.entries
  ).toEqual({ activeGroupIdByWorktree: { set: { w: 'working' }, remove: [] } })
})

it('forgetEntries unsettles keyed writes while keeping untouched keys acknowledged', async () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const patch = { activeGroupIdByWorktree: { a: '1', b: '2' } }
  const applied = Promise.resolve()
  acknowledged.prepareWholeWrite(stubRouting, ['tabsByWorktree'], patch, new Set(['local']), {
    local: patch
  })(applied)
  acknowledged.diff('local', patch).acknowledge()
  await applied
  expect(acknowledged.settledHosts(stubRouting, ['tabsByWorktree'])).toEqual(new Set(['local']))

  acknowledged.forgetEntries('local', { activeGroupIdByWorktree: ['a'] })
  expect(acknowledged.settledHosts(stubRouting, ['tabsByWorktree'])).toBeNull()
  expect(acknowledged.diff('local', { activeGroupIdByWorktree: { a: '1', b: '2' } }).patch).toEqual(
    {
      fields: {},
      entries: { activeGroupIdByWorktree: { set: { a: '1' }, remove: [] } }
    }
  )
})

it('a save can acknowledge titles and still owe a normalized terminal layout', async () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const layout = { root: null, activeLeafId: null, expandedLeafId: null }
  const patch = { tabsByWorktree: { w: [] }, terminalLayoutsByTabId: { t: layout } }
  const written = Promise.resolve()
  acknowledged.prepareWholeWrite(stubRouting, ['tabsByWorktree'], patch, new Set(['local']), {
    local: patch
  })(written)
  acknowledged.diff('local', patch).acknowledge()
  acknowledged.forgetEntries('local', { terminalLayoutsByTabId: ['t'] })
  await written
  expect(acknowledged.settledHosts(stubRouting, ['tabsByWorktree'])).toEqual(new Set(['local']))
  expect(acknowledged.diff('local', patch).patch.entries).toEqual({
    terminalLayoutsByTabId: { set: { t: layout }, remove: [] }
  })
})

it('forgetting an unrelated keyed field keeps an in-flight whole save valid', async () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  acknowledged.diff('local', { activeTabIdByWorktree: { w: 'tab' } }).acknowledge()
  const patch = { activeGroupIdByWorktree: { w: 'idle' } }
  const written = Promise.resolve()
  acknowledged.prepareWholeWrite(stubRouting, ['tabsByWorktree'], patch, new Set(['local']), {
    local: patch
  })(written)
  acknowledged.forgetEntries('local', { activeTabIdByWorktree: ['w'] })
  await written
  expect(acknowledged.settledHosts(stubRouting, ['tabsByWorktree'])).toEqual(new Set(['local']))
})

it('acknowledgeDrawnChatLabels suppresses echo for host-titled chats without hiding other edits', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const chatTab = {
    id: 'chat-1',
    entityId: 'session-1',
    contentType: 'agent-session' as const,
    label: 'Old title',
    customLabel: null,
    color: null,
    worktreeId: 'w',
    groupId: 'g',
    sortOrder: 0,
    createdAt: 1,
    isPinned: false
  }
  const termTab = {
    id: 'term-1',
    entityId: 'term-1',
    contentType: 'terminal' as const,
    label: 'Terminal',
    customLabel: null,
    color: null,
    worktreeId: 'w',
    groupId: 'g',
    sortOrder: 1,
    createdAt: 2,
    isPinned: false
  }
  acknowledged.diff('local', { unifiedTabs: { w: [chatTab, termTab] } }).acknowledge()
  acknowledged.acknowledgeDrawnChatLabels('local', [
    { worktreeId: 'w', tabId: 'chat-1', label: 'Host title' },
    { worktreeId: 'w', tabId: 'term-1', label: 'Ignored terminal rename' }
  ])
  const afterHostTitle = [{ ...chatTab, label: 'Host title' }, termTab]
  expect(acknowledged.diff('local', { unifiedTabs: { w: afterHostTitle } }).patch).toEqual({
    fields: {},
    entries: {}
  })
  const afterUserRename = [{ ...chatTab, label: 'User title' }, termTab]
  expect(acknowledged.diff('local', { unifiedTabs: { w: afterUserRename } }).patch.entries).toEqual(
    {
      unifiedTabs: { set: { w: afterUserRename }, remove: [] }
    }
  )
  const afterTermRename = [afterHostTitle[0], { ...termTab, label: 'Ignored terminal rename' }]
  expect(acknowledged.diff('local', { unifiedTabs: { w: afterTermRename } }).patch.entries).toEqual(
    {
      unifiedTabs: { set: { w: afterTermRename }, remove: [] }
    }
  )
})

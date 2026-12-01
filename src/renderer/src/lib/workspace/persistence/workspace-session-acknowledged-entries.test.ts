import { expect, it } from 'vitest'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { HostSessionRouting } from './workspace-session-host-routing'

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
    fields: { activeGroupIdByWorktree: { w: 'idle' } },
    entries: {}
  })
})

it('forgetEntries unsettles keyed writes while keeping untouched keys acknowledged', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  const mark = acknowledged.settleMark()
  acknowledged.diff('local', { activeGroupIdByWorktree: { a: '1', b: '2' } }).acknowledge()
  acknowledged.settle(
    mark,
    stubRouting,
    ['tabsByWorktree'],
    ['activeGroupIdByWorktree'],
    new Set(['local'])
  )
  expect(acknowledged.isSettled(stubRouting, ['tabsByWorktree'])).toBe(true)

  acknowledged.forgetEntries('local', { activeGroupIdByWorktree: ['a'] })
  expect(acknowledged.isSettled(stubRouting, ['tabsByWorktree'])).toBe(false)
  expect(acknowledged.diff('local', { activeGroupIdByWorktree: { a: '1', b: '2' } }).patch).toEqual(
    {
      fields: {},
      entries: { activeGroupIdByWorktree: { set: { a: '1' }, remove: [] } }
    }
  )
})

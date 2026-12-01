import { expect, it } from 'vitest'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { HostSessionRouting } from './workspace-session-host-routing'

const stubRouting: HostSessionRouting = {
  hostIdByWorktreeId: () => 'local',
  claims: new Map()
}

it('keeps a host’s keyed acknowledgement when another host is forgotten', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  acknowledged
    .diff('ssh:b', { activeGroupIdByWorktree: { w: 'idle', untouched: 'stay' } })
    .acknowledge()
  const keyed = acknowledged.diffEntries('ssh:b', { activeGroupIdByWorktree: { w: 'working' } })
  // Another host skipped the same save before ssh:b answered; ssh:b applied 'working'.
  acknowledged.forget('ssh:a')
  keyed?.acknowledge()

  // The value flips back: main holds 'working', so only 'w' is sent and 'untouched' stays acknowledged.
  expect(
    acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'idle', untouched: 'stay' } }).patch
  ).toEqual({
    fields: {},
    entries: { activeGroupIdByWorktree: { set: { w: 'idle' }, remove: [] } }
  })
})

it('does not discard host B’s acknowledged field when host A returns normalizedEntries', () => {
  const countSentEntries = (fleetPerHost: number) => {
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const hostA: Record<string, string> = {}
    const hostB: Record<string, string> = {}
    for (let i = 0; i < fleetPerHost; i += 1) {
      hostA[`a-${i}`] = 'v0'
      hostB[`b-${i}`] = 'v0'
    }
    acknowledged.diff('ssh:a', { activeGroupIdByWorktree: hostA }).acknowledge()
    acknowledged.diff('ssh:b', { activeGroupIdByWorktree: hostB }).acknowledge()

    const keyedA = acknowledged.diffEntries('ssh:a', { activeGroupIdByWorktree: { 'a-0': 'v1' } })
    const keyedB = acknowledged.diffEntries('ssh:b', { activeGroupIdByWorktree: { 'b-0': 'v1' } })
    keyedA?.acknowledge()
    // Host A normalizes an entry before host B's keyed acknowledgement lands.
    acknowledged.forgetEntries('ssh:a', { activeGroupIdByWorktree: ['a-0'] })
    keyedB?.acknowledge()

    const nextB = { ...hostB, 'b-0': 'v1', 'b-1': 'v2' }
    const diff = acknowledged.diff('ssh:b', { activeGroupIdByWorktree: nextB }).patch
    const wholeFields = Object.keys(diff.fields).length
    const entryKeys = Object.keys(diff.entries.activeGroupIdByWorktree?.set ?? {}).length
    return { wholeFields, entryKeys }
  }

  expect(countSentEntries(20)).toEqual({ wholeFields: 0, entryKeys: 1 })
  expect(countSentEntries(200)).toEqual({ wholeFields: 0, entryKeys: 1 })
})

it('forgets a host’s field when a same-host baseline replacement races its keyed acknowledgement', () => {
  const acknowledged = new AcknowledgedWorkspaceSessionEntries()
  acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'idle' } }).acknowledge()
  const keyed = acknowledged.diffEntries('ssh:b', { activeGroupIdByWorktree: { w: 'working' } })
  // A same-host whole write acknowledged before the older keyed ack landed.
  acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'newer' } }).acknowledge()
  keyed?.acknowledge()

  expect(acknowledged.diff('ssh:b', { activeGroupIdByWorktree: { w: 'newer' } }).patch).toEqual({
    fields: { activeGroupIdByWorktree: { w: 'newer' } },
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

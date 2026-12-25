import { expect, it } from 'vitest'
import { nativeStackReturn, type NativeStackState } from './native-stack-return'

it('returns to a group room reopened in place instead of naming another screen', () => {
  const state: NativeStackState = {
    key: 'host-stack',
    index: 1,
    routes: [
      {
        key: 'room',
        name: 'h/[hostId]/group/[groupId]',
        params: { hostId: 'desktop', groupId: 'g1', threadId: '', roomOpen: '2' }
      },
      { key: 'tasks', name: 'h/[hostId]/tasks', params: { hostId: 'desktop' } }
    ]
  }

  expect(nativeStackReturn(state, '/h/desktop/group/g1')).toEqual({
    target: 'host-stack',
    source: 'tasks',
    count: 1
  })
})

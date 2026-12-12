import { describe, expect, it } from 'vitest'
import { admitTabPopoutTarget } from '../../shared/app-lifecycle/windows/tab-popout-types'

describe('admitTabPopoutTarget', () => {
  it('accepts valid chat and terminal popout targets and rejects malformed payloads', () => {
    expect(
      admitTabPopoutTarget({
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        title: 'Pi Chat',
        kind: 'chat',
        sessionId: 'sess-1'
      })
    ).toEqual({
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      title: 'Pi Chat',
      kind: 'chat',
      sessionId: 'sess-1'
    })

    expect(admitTabPopoutTarget(null)).toBeNull()
    expect(
      admitTabPopoutTarget({ tabId: '', worktreeId: 'wt-1', title: 'x', kind: 'chat' })
    ).toBeNull()
    expect(
      admitTabPopoutTarget({ tabId: 'tab-1', worktreeId: 'wt-1', title: 'x', kind: 'browser' })
    ).toBeNull()
  })
})

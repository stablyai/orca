import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ revision: 0, cancel: vi.fn() }))

vi.mock('@/lib/agent-session/open/bot-thread-open-lifecycle', () => ({
  botThreadOpenRevision: () => mocks.revision,
  cancelPendingBotThreadOpen: mocks.cancel
}))

import { beginBotHomeOpen, watchBotOpenIntent } from './bot-open-intent'

const selection = {
  activeView: 'terminal',
  activeWorkspaceKey: 'folder:one',
  activeWorktreeId: 'folder:one',
  activeWorkspaceExecutionHostId: 'local',
  activePendingCreationId: null,
  activeTabId: 'thread-a'
}

beforeEach(() => {
  mocks.revision = 0
  mocks.cancel.mockClear()
})

describe('bot open intent', () => {
  it('keeps a newer Home selection ahead of an in-flight thread open', () => {
    const intent = watchBotOpenIntent({ getState: () => selection, subscribe: () => () => {} })

    beginBotHomeOpen()

    expect(intent.moved()).toBe(true)
  })

  it('keeps a newer Home selection ahead of an in-flight Home open', () => {
    const first = beginBotHomeOpen()

    beginBotHomeOpen()

    expect(first.moved()).toBe(true)
  })

  it('keeps a newer chat selection ahead of an in-flight Home open', () => {
    let listener = (): void => {}
    const intent = watchBotOpenIntent({
      getState: () => selection,
      subscribe: (next) => {
        listener = next
        return () => {}
      }
    })

    selection.activeTabId = 'thread-b'
    listener()

    expect(intent.moved()).toBe(true)
  })
})

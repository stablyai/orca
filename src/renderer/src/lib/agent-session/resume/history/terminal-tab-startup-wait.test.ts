import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  waitForTerminalTabStartup,
  type TerminalTabStartupState
} from './terminal-tab-startup-wait'

function harness(initial: TerminalTabStartupState) {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next: TerminalTabStartupState) {
      state = next
      for (const listener of listeners) {
        listener()
      }
    },
    listenerCount: () => listeners.size
  }
}

const pendingState = (tabId: string): TerminalTabStartupState => ({
  tabsByWorktree: { worktree: [{ id: tabId, ptyId: null }] },
  pendingStartupByTabId: { [tabId]: { command: 'jcode --resume child' } }
})

const startedState = (tabId: string): TerminalTabStartupState => ({
  tabsByWorktree: { worktree: [{ id: tabId, ptyId: 'pty-1' }] },
  pendingStartupByTabId: {}
})

afterEach(() => {
  vi.useRealTimers()
})

describe('waitForTerminalTabStartup', () => {
  it('resolves immediately for a tab that already owns a PTY', async () => {
    const store = harness(startedState('tab-1'))

    await expect(waitForTerminalTabStartup({ tabId: 'tab-1', ...store })).resolves.toBe(true)
    expect(store.listenerCount()).toBe(0)
  })

  it('resolves false when the tab is already gone', async () => {
    const store = harness({ tabsByWorktree: {}, pendingStartupByTabId: {} })

    await expect(waitForTerminalTabStartup({ tabId: 'tab-1', ...store })).resolves.toBe(false)
  })

  it('does not match a tab that only exists in another worktree', async () => {
    const store = harness({
      tabsByWorktree: { other: [{ id: 'tab-1', ptyId: 'pty-1' }] },
      pendingStartupByTabId: {}
    })

    await expect(
      waitForTerminalTabStartup({ tabId: 'tab-1', worktreeId: 'worktree', ...store })
    ).resolves.toBe(false)
  })

  it('waits for the queued startup to be spent before reporting a start', async () => {
    const store = harness(pendingState('tab-1'))
    const waiting = waitForTerminalTabStartup({ tabId: 'tab-1', ...store })

    store.set({
      ...pendingState('tab-1'),
      tabsByWorktree: { worktree: [{ id: 'tab-1', ptyId: 'pty-1' }] }
    })
    expect(store.listenerCount()).toBe(1)

    store.set(startedState('tab-1'))
    await expect(waiting).resolves.toBe(true)
    expect(store.listenerCount()).toBe(0)
  })

  it('resolves false when the tab disappears while waiting', async () => {
    const store = harness(pendingState('tab-1'))
    const waiting = waitForTerminalTabStartup({ tabId: 'tab-1', ...store })

    store.set({ tabsByWorktree: {}, pendingStartupByTabId: {} })
    await expect(waiting).resolves.toBe(false)
  })

  it('resolves false at the deadline without a terminal', async () => {
    vi.useFakeTimers()
    const store = harness(pendingState('tab-1'))
    const waiting = waitForTerminalTabStartup({ tabId: 'tab-1', ...store, timeoutMs: 50 })

    await vi.advanceTimersByTimeAsync(50)
    await expect(waiting).resolves.toBe(false)
    expect(store.listenerCount()).toBe(0)
  })
})

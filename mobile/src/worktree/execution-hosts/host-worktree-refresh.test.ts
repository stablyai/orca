import { beforeEach, expect, it, vi } from 'vitest'
import type { SharedClientEventsClient } from '../../transport/connection/shared-client-events'
import { startHostWorktreeRefresh } from './host-worktree-refresh'

const subscribe = vi.hoisted(() => vi.fn())

vi.mock('../../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: subscribe
}))

beforeEach(() => {
  subscribe.mockReset().mockReturnValue(vi.fn())
})

it('resends owed settings when the foreground event precedes currentState', () => {
  let listener: ((state: string) => void) | undefined
  const appState = {
    currentState: 'background',
    addEventListener: (_type: 'change', next: (state: string) => void) => {
      listener = next
      return { remove: vi.fn() }
    }
  }
  const syncViewSettings = vi.fn(async () => {})
  const client: SharedClientEventsClient = {
    subscribe: vi.fn(() => vi.fn()),
    getState: () => 'connected',
    getLastConnectedAt: () => 0,
    getGeneration: () => 0,
    onStateChange: () => vi.fn()
  }
  const stop = startHostWorktreeRefresh({
    client,
    refreshWorktrees: vi.fn(),
    syncViewSettings,
    appState
  })

  syncViewSettings.mockClear()
  subscribe.mock.calls[0]?.[1]({ type: 'workspaceViewChanged' })
  listener?.('active')

  expect(syncViewSettings).toHaveBeenCalledWith({ resend: true })
  stop()
})

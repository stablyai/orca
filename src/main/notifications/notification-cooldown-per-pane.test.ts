import { describe, expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import { createNotificationDeliveryService } from './notification-delivery-service'

function unfocusedDesktop() {
  let now = 1_000
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({ ...getDefaultNotificationSettings(), terminalBell: true }),
    findActiveWindow: () => null,
    isWindowVisible: () => true,
    isAppFocused: () => false,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification: () => {},
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: () => {},
    deliverNative,
    platform: 'linux',
    now: () => now
  })
  return {
    deliverNative,
    dispatch: (request: NotificationDispatchRequest) => service.dispatch(request),
    advance: (ms: number) => {
      now += ms
    }
  }
}

/** A terminal-agent request as the renderer sends it: no attentionKey, keyed by its pane. */
function paneRequest(
  leaf: string,
  overrides: Partial<NotificationDispatchRequest>
): NotificationDispatchRequest {
  return {
    source: 'agent-task-complete',
    worktreeId: 'repo::/ws',
    worktreeLabel: 'ws',
    paneKey: `tab-1:${leaf}`,
    isActiveWorktree: false,
    ...overrides
  }
}

describe('desktop notification cooldown across split panes', () => {
  it("alerts for a second pane's blocked agent right after another pane finished", () => {
    const desktop = unfocusedDesktop()
    expect(desktop.dispatch(paneRequest('leaf-a', { agentState: 'done' }))).toEqual({
      delivered: true
    })
    desktop.advance(2_000)

    expect(desktop.dispatch(paneRequest('leaf-b', { agentState: 'blocked' }))).toEqual({
      delivered: true
    })
    expect(desktop.deliverNative).toHaveBeenCalledTimes(2)
  })

  it("still collapses a pane's bell that follows its own blocked alert", () => {
    const desktop = unfocusedDesktop()
    desktop.dispatch(paneRequest('leaf-b', { agentState: 'blocked' }))
    desktop.advance(200)

    expect(desktop.dispatch(paneRequest('leaf-b', { source: 'terminal-bell' }))).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
  })

  it("still collapses a pane's blocked alert that follows its own bell", () => {
    const desktop = unfocusedDesktop()
    desktop.dispatch(paneRequest('leaf-b', { source: 'terminal-bell' }))
    desktop.advance(200)

    expect(desktop.dispatch(paneRequest('leaf-b', { agentState: 'blocked' }))).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
  })

  it('still shows one banner when two panes finish together', () => {
    const desktop = unfocusedDesktop()
    desktop.dispatch(paneRequest('leaf-a', { agentState: 'done' }))

    expect(desktop.dispatch(paneRequest('leaf-b', { agentState: 'done' }))).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
    expect(desktop.deliverNative).toHaveBeenCalledOnce()
  })

  it("still collapses one pane's bell and finish that land together", () => {
    const desktop = unfocusedDesktop()
    desktop.dispatch(paneRequest('leaf-a', { source: 'terminal-bell' }))

    expect(desktop.dispatch(paneRequest('leaf-a', { agentState: 'done' }))).toEqual({
      delivered: false,
      reason: 'cooldown'
    })
    expect(desktop.deliverNative).toHaveBeenCalledOnce()
  })
})

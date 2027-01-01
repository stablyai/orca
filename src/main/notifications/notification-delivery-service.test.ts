import { describe, expect, it, vi } from 'vitest'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '#shared/notifications/notification-settings-types'
import { createNotificationDeliveryService } from './notification-delivery-service'

const SETTINGS: NotificationSettings = {
  enabled: true,
  agentTaskComplete: true,
  agentNeedsInput: true,
  terminalBell: true,
  suppressWhenFocused: true,
  customSoundId: 'none',
  customSoundPath: null,
  customSoundVolume: 0,
  mutedNotificationSourceIds: [],
  notifyHiddenWorkspaces: true,
  dockUnreadBadge: true
}

// Catches duplicate desktop/phone failure notices across window reloads and pop-out windows.
describe('createNotificationDeliveryService', () => {
  it('tells a terminal failure turn once across reloads and windows, then allows a newer turn', async () => {
    let clock = 1_760_000_000_000
    const mobile = vi.fn()
    const native = vi.fn(() => ({ delivered: true as const }))
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => SETTINGS,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isAppFocused: () => false,
      setTrayAttention: () => {},
      isNotificationSupported: () => true,
      dispatchMobileNotification: mobile,
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => {},
      deliverNative: native,
      platform: 'linux',
      now: () => clock
    })
    const failure = (faultAt: number): NotificationDispatchRequest => ({
      source: 'agent-task-complete',
      worktreeId: 'wt-1',
      paneKey: 'tab-1:leaf-1',
      agentType: 'claude',
      agentState: 'done',
      agentTurnOutcome: 'failure',
      agentAttentionAt: faultAt,
      thread: { faultAt }
    })

    expect(await service.dispatch(failure(1000))).toEqual({ delivered: true })
    expect(native).toHaveBeenCalledTimes(1)
    expect(mobile).toHaveBeenCalledTimes(1)

    // Past desktop/mobile burst cooldown (simulates reload or pop-out window sending the same failed turn).
    clock += 15_000
    expect(await service.dispatch(failure(1000))).toEqual({ delivered: false, reason: 'cooldown' })
    expect(native).toHaveBeenCalledTimes(1)
    expect(mobile).toHaveBeenCalledTimes(1)

    // A later failed turn on the same pane still notifies once.
    clock += 15_000
    expect(await service.dispatch(failure(2000))).toEqual({ delivered: true })
    expect(native).toHaveBeenCalledTimes(2)
    expect(mobile).toHaveBeenCalledTimes(2)
  })
})

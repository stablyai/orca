import { describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import { createClaudeUsageLimitNotices } from './claude-usage-limit-notice'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

function window(usedPercent: number, resetsAt: number | null = NOW + HOUR): RateLimitWindow {
  return { usedPercent, windowMinutes: 300, resetsAt, resetDescription: resetsAt ? '3 PM' : null }
}

type NoticeState = Pick<RateLimitState, 'claude' | 'claudeTarget'> &
  Partial<Pick<RateLimitState, 'inactiveClaudeAccounts'>>

function state(
  claude: Partial<ProviderRateLimits> & { authProvenance?: string },
  inactive: ProviderRateLimits | null = null
): NoticeState {
  const { authProvenance = 'system', ...rest } = claude
  return {
    claude: {
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: NOW,
      error: null,
      status: 'ok',
      usageMetadata: { authProvenance },
      ...rest
    },
    claudeTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: inactive
      ? [{ accountId: 'other', rateLimits: inactive, updatedAt: NOW, isFetching: false }]
      : []
  }
}

type NoticeSettings = Parameters<typeof createClaudeUsageLimitNotices>[0]['settings']

function setup(settings: Partial<ReturnType<NoticeSettings>> = {}) {
  let now = NOW
  const notify = vi.fn()
  const onState = createClaudeUsageLimitNotices({
    settings: () => ({
      notifications: getDefaultNotificationSettings(),
      claudeManagedAccounts: [],
      managedAccountDisplayNames: {},
      ...settings
    }),
    notify,
    now: () => now
  })
  return { onState, notify, advance: (ms: number) => (now += ms) }
}

describe('createClaudeUsageLimitNotices', () => {
  it('warns at 90% of the 5-hour window and 97% of the weekly window', () => {
    const { onState, notify } = setup()
    onState(state({ session: window(89), weekly: window(96) }))
    expect(notify).not.toHaveBeenCalled()

    onState(state({ session: window(90.4), weekly: window(97) }))
    expect(notify.mock.calls.map(([notice]) => notice)).toEqual([
      {
        id: 'claude-usage-limit:system:session',
        title: 'Claude is near its usage limit',
        body: 'Your Claude login has used 90% of its 5-hour limit. It resets 3 PM.'
      },
      {
        id: 'claude-usage-limit:system:weekly',
        title: 'Claude is near its usage limit',
        body: 'Your Claude login has used 97% of its weekly limit. It resets 3 PM.'
      }
    ])
  })

  it('warns once per window and again after the window resets', () => {
    const { onState, notify, advance } = setup()
    onState(state({ session: window(91) }))
    onState(state({ session: window(95) }))
    expect(notify).toHaveBeenCalledTimes(1)

    advance(HOUR + 1)
    // The last reading from before the reset is not the new window.
    onState(state({ session: window(95, NOW) }))
    expect(notify).toHaveBeenCalledTimes(1)

    onState(state({ session: window(92, NOW + 6 * HOUR) }))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('holds a warning without a reset time until a later reading gives one', () => {
    const { onState, notify, advance } = setup()
    onState(state({ session: window(91, null) }))
    // An idle session's older report reads lower in the same window; it doesn't end the hold.
    onState(state({ session: window(89, null) }))
    onState(state({ session: window(95, null) }))
    // Neither does a snapshot of an earlier window whose reset already passed.
    onState(state({ session: window(99, NOW - 1) }))
    onState(state({ session: window(95, null) }))
    expect(notify).toHaveBeenCalledTimes(1)

    // A reset time inside the 5-hour guess is that same window, so the hold now ends then.
    onState(state({ session: window(96, NOW + HOUR) }))
    expect(notify).toHaveBeenCalledTimes(1)
    advance(2 * HOUR)
    onState(state({ session: window(91, NOW + 4 * HOUR) }))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('takes a reset past the guessed deadline as a new window', () => {
    const { onState, notify, advance } = setup()
    onState(state({ session: window(91, null) }))
    advance(HOUR)
    onState(state({ session: window(92, NOW + 6 * HOUR) }))
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('stays quiet when the toggle or desktop notifications are off', () => {
    const off = setup({ claudeUsageLimitNotice: false })
    off.onState(state({ session: window(99) }))
    const muted = setup({ notifications: { ...getDefaultNotificationSettings(), enabled: false } })
    muted.onState(state({ session: window(99) }))
    expect(off.notify).not.toHaveBeenCalled()
    expect(muted.notify).not.toHaveBeenCalled()
  })

  it('counts only the selected account and names it', () => {
    const account: ClaudeManagedAccount = {
      id: 'work',
      email: 'work@example.com',
      managedAuthPath: '/accounts/work',
      authMethod: 'subscription-oauth',
      createdAt: NOW,
      updatedAt: NOW,
      lastAuthenticatedAt: NOW
    }
    const { onState, notify } = setup({ claudeManagedAccounts: [account] })
    const inactive = { ...state({ session: window(99) }).claude! }
    onState(state({ session: window(50) }, inactive))
    expect(notify).not.toHaveBeenCalled()

    onState(state({ session: window(93, null), authProvenance: 'profile:work' }))
    expect(notify).toHaveBeenCalledWith({
      id: 'claude-usage-limit:profile:work:session',
      title: 'Claude is near its usage limit',
      body: 'work@example.com has used 93% of its 5-hour limit.'
    })
  })
})

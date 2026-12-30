import { expect, it } from 'vitest'
import { claudeSelectionApplier } from './selection/claude-account-selection-sync'
import { ClaudeSelectionNotifications } from './selection/claude-selection-notifications'

// A launch racing a manual pick must not lose that pick's check: an idle chat would stay on the old account.
it.each(['abort', 'restore', 'restore unasked', 'switch'])(
  'preserves a deferred manual check only when a launch leaves the account intact (%s)',
  async (outcome) => {
    const notifications = new ClaudeSelectionNotifications()
    const checks: (() => boolean)[] = []
    notifications.onSelectionApplied((check) => checks.push(check))
    notifications.settled('moved')
    const previous = { activeClaudeManagedAccountId: 'b' }
    let saved = previous
    const apply = claudeSelectionApplier(
      () => ({
        syncForCurrentSelection: async () => {
          throw new Error('publish failed')
        },
        publishAll: async () => {}
      }),
      (patch) => {
        saved = { activeClaudeManagedAccountId: patch.activeClaudeManagedAccountId ?? '' }
      },
      (result) => notifications.settled(result)
    )
    await notifications.track(async () => {
      if (outcome !== 'restore unasked') {
        expect(checks[0]!()).toBe(false)
      }
      if (outcome.startsWith('restore')) {
        await expect(
          apply(previous, undefined, { activeClaudeManagedAccountId: 'c' })
        ).rejects.toThrow('publish failed')
        expect(saved).toEqual(previous)
      } else if (outcome === 'switch') {
        notifications.settled('moved')
      }
    }, true)
    if (outcome === 'switch') {
      // An invalidated manual check must not wake idle chats when a later launch aborts.
      await notifications.track(async () => {
        expect(checks[0]!()).toBe(false)
      }, true)
      expect(checks).toHaveLength(1)
      expect(checks[0]!()).toBe(false)
    } else if (outcome === 'restore unasked') {
      expect(checks).toHaveLength(1)
      expect(checks[0]!()).toBe(true)
    } else {
      expect(checks).toHaveLength(2)
      expect(checks[1]!()).toBe(true)
    }
  }
)

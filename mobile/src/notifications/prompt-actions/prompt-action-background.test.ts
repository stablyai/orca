import { beforeEach, describe, expect, it, vi } from 'vitest'

const dismiss = vi.fn()
const schedule = vi.fn()
const respond = vi.fn()

vi.mock('expo-task-manager', () => ({ defineTask: vi.fn(), isAvailableAsync: vi.fn() }))
vi.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: vi.fn(),
  dismissNotificationAsync: dismiss,
  scheduleNotificationAsync: schedule,
  registerTaskAsync: vi.fn()
}))
vi.mock('../foreground-delivery/desktop-notification-channel', () => ({
  DESKTOP_NOTIFICATION_CHANNEL_ID: 'desktop'
}))
vi.mock('./prompt-action-categories', () => ({ ensurePromptActionCategory: vi.fn() }))
vi.mock('./prompt-action-respond', () => ({ respondToPrompt: respond }))

const { handlePromptActionResponse } = await import('./prompt-action-background')

let counter = 0
function tap(actionIdentifier: string) {
  counter += 1
  return {
    actionIdentifier,
    notification: {
      request: {
        identifier: `n${counter}`,
        content: {
          data: {
            hostFingerprint: 'abcd',
            category: 'orca.prompt',
            prompt: JSON.stringify({
              promptId: 'p',
              options: [{ optionId: 'allow', label: 'Allow', role: 'approve' }]
            })
          }
        },
        trigger: null
      }
    }
  } as never
}

beforeEach(() => {
  dismiss.mockReset()
  schedule.mockReset()
  respond.mockReset()
})

describe('handlePromptActionResponse', () => {
  it('ignores the Open action and unknown actions', async () => {
    expect(await handlePromptActionResponse(tap('open'))).toBe(false)
    expect(respond).not.toHaveBeenCalled()
  })

  it.each(['answered', 'stale'])('dismisses the notification when the outcome is %s', async (o) => {
    respond.mockResolvedValue(o)
    expect(await handlePromptActionResponse(tap('allow'))).toBe(true)
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(schedule).not.toHaveBeenCalled()
  })

  it.each(['needs-phone', 'changed', 'unavailable'])(
    'replaces the notification with a notice when the outcome is %s',
    async (o) => {
      respond.mockResolvedValue(o)
      const response = tap('deny')
      await handlePromptActionResponse(response)
      expect(dismiss).not.toHaveBeenCalled()
      const call = schedule.mock.calls[0][0]
      expect(call.identifier).toBe(`n${counter}`)
      // Same route data as the alert, but no category, so the buttons do not come back.
      expect(call.content.data.hostFingerprint).toBe('abcd')
      expect(call.content.categoryIdentifier).toBeUndefined()
    }
  )

  it('answers one tap once when the task and the listener both see it', async () => {
    respond.mockResolvedValue('answered')
    const response = tap('allow')
    expect(await handlePromptActionResponse(response)).toBe(true)
    expect(await handlePromptActionResponse(response)).toBe(false)
    expect(respond).toHaveBeenCalledTimes(1)
  })
})

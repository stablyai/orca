import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { getDefaultNotificationSettings } from '../../../shared/notifications/notification-settings-defaults'

const { banner, send } = vi.hoisted(() => ({
  banner: { click: (): void => {} },
  send: vi.fn()
}))

vi.mock('electron', () => ({
  Notification: class extends EventEmitter {
    show(): void {
      banner.click = () => void this.emit('click')
    }
  }
}))
vi.mock('../../window/ownership/workspace-selection', () => ({
  selectWorkspace: (_ws: unknown, opts: { afterSelect: (win: unknown) => void }) => {
    opts.afterSelect({ webContents: { send } })
    return Promise.resolve(true)
  }
}))

const { deliverNativeNotification } = await import('./native-notification-delivery')

const originalPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  vi.useRealTimers()
})

it('opens the chat when its macOS notification is clicked in Notification Center hours later', () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
  vi.useFakeTimers()
  const paneKey = chatPaneKey('session-1')
  deliverNativeNotification(
    {
      source: 'agent-task-complete',
      surface: 'agent-session',
      notificationId: 'turn-1',
      worktreeId: 'folder:bot-home',
      paneKey
    },
    { title: 'Sample Bot - Claude finished', body: 'Done' },
    getDefaultNotificationSettings()
  )

  vi.advanceTimersByTime(3 * 60 * 60 * 1000)
  banner.click()

  expect(send).toHaveBeenCalledExactlyOnceWith(
    'ui:focusEditorTab',
    expect.objectContaining({ worktreeId: 'folder:bot-home', paneKey })
  )
})

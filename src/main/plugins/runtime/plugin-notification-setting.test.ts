import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { setRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationEvent
} from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import { pluginRuntimeDelegate } from './plugin-runtime-binding'

afterEach(() => setRuntimeDesktopSurface(null))

it('sends a plugin notification to the desktop and phones only while notifications are on', async () => {
  const banners: string[] = []
  const phones: MobileNotificationEvent[] = []
  setRuntimeDesktopSurface({
    showNotification: ({ title }) => {
      banners.push(title)
      return true
    },
    hasWindow: () => false,
    hasLiveRenderer: () => false,
    sendToWindow: () => false,
    requestRenderer: () => Promise.reject(new Error('no window'))
  })
  const controller = new RuntimeMobileNotificationController()
  controller.onDispatched((event) => phones.push(event))
  const notifications = { ...getDefaultSettings('/home/example').notifications, enabled: false }
  const delegate = pluginRuntimeDelegate(
    {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      listAgentTasksByPaneKey: () => ({}),
      requireStore: () => ({ getSettings: () => ({ notifications }) }),
      dispatchPluginNotification: controller.dispatchPlugin.bind(controller)
    },
    () => []
  )
  const show = () =>
    delegate.dispatchPluginNotification({ pluginId: 'example.plugin', title: 'Hello' })

  await expect(show()).resolves.toEqual({ delivered: false })
  expect(banners).toEqual([])
  expect(phones).toEqual([])

  notifications.enabled = true
  await expect(show()).resolves.toEqual({ delivered: true })
  expect(banners).toEqual(['example.plugin: Hello'])
  expect(phones).toHaveLength(1)
})

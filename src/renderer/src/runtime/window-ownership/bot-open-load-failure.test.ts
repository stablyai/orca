// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'

vi.mock('./bot-open-routing-listener', () => {
  throw new TypeError('Failed to fetch dynamically imported module: bot-open-routing-listener.js')
})
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import { installBotOpenRoutingListener } from './window-ownership-routed-listeners'

it('says a live bot open failed instead of reloading the window and losing it', async () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let push: (request: BotOpenRequest) => void = () => {}
  Object.assign(window, {
    api: {
      ownership: {
        onBotOpen: (listener: typeof push) => {
          push = listener
          return () => {}
        },
        consumePendingBotOpen: async () => null
      }
    }
  })
  installBotOpenRoutingListener([])
  push({
    hostId: 'local',
    botId: 'bot',
    homeWorkspaceKey: 'folder:home',
    target: { kind: 'file', path: 'report.md', confined: true }
  })

  await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1), { timeout: 3_000 })
  expect(reload).not.toHaveBeenCalled()

  // The same failure with nothing to lose does reload, so the check above can fail.
  createLazyEventBridge(() => import('./bot-open-routing-listener')).bind(() => {})()
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 3_000 })
})

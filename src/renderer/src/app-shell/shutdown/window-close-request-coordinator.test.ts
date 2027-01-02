// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  dispatchWindowCloseRequest,
  registerWindowCloseGuard
} from './window-close-request-coordinator'

it("saves the other fields' text before a refused save keeps the window open", async () => {
  const cancelWindowClose = vi.fn()
  const confirmWindowClose = vi.fn()
  vi.stubGlobal('api', { ui: { cancelWindowClose, confirmWindowClose } })
  const saved: string[] = []
  registerWindowCloseGuard(() => 'stay')
  registerWindowCloseGuard(async () => {
    saved.push('name')
    return true
  })
  await dispatchWindowCloseRequest({ isQuitting: true })
  expect(saved).toEqual(['name'])
  expect(cancelWindowClose).toHaveBeenCalledOnce()
  expect(confirmWindowClose).not.toHaveBeenCalled()
})

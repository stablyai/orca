import { afterEach, expect, it, vi } from 'vitest'
import { consumeAppMenuPasteRequest, sendAppMenuPasteRequest } from './app-menu-paste-request'

afterEach(() => {
  vi.useRealTimers()
})

function popoutRenderer() {
  const ids: string[] = []
  const send = (_channel: string, request: { nativePasteRequestId: string }): void => {
    ids.push(request.nativePasteRequestId)
  }
  return { ids, webContents: { send } }
}

it('accepts only an unexpired id main sent to that renderer, once', () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const popout = popoutRenderer()
  const other = popoutRenderer()
  expect(consumeAppMenuPasteRequest(popout.webContents, undefined)).toBe(false)

  sendAppMenuPasteRequest(popout.webContents)
  const [id] = popout.ids
  expect(consumeAppMenuPasteRequest(other.webContents, id)).toBe(false)
  expect(consumeAppMenuPasteRequest(popout.webContents, `${id}x`)).toBe(false)
  expect(consumeAppMenuPasteRequest(popout.webContents, id)).toBe(true)
  expect(consumeAppMenuPasteRequest(popout.webContents, id)).toBe(false)

  sendAppMenuPasteRequest(popout.webContents)
  vi.advanceTimersByTime(10_001)
  expect(consumeAppMenuPasteRequest(popout.webContents, popout.ids[1])).toBe(false)
})

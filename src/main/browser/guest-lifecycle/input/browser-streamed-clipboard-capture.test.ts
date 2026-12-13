import { describe, expect, it } from 'vitest'
import type { IpcMainEvent, WebContents } from 'electron'
import {
  beginStreamedBrowserClipboardCapture,
  registerStreamedBrowserClipboard
} from './browser-streamed-clipboard-capture'

describe('streamed browser clipboard capture', () => {
  it('returns only text supplied by the active page during its click', () => {
    const mainFrame = { url: 'https://example.test/' }
    let send: ((event: IpcMainEvent, text: unknown) => void) | undefined
    const guest = {
      mainFrame,
      ipc: {
        on: (_channel: string, receive: (event: IpcMainEvent, text: unknown) => void) => {
          send = receive
        }
      }
    } as unknown as WebContents
    const submit = (senderFrame: object, text: unknown): unknown => {
      const event = { senderFrame } as IpcMainEvent
      send?.(event, text)
      return event.returnValue
    }
    registerStreamedBrowserClipboard(guest)
    expect(submit(mainFrame, 'outside click')).toBe('unhandled')
    const capture = beginStreamedBrowserClipboardCapture(guest)
    expect(beginStreamedBrowserClipboardCapture(guest)).toBeUndefined()
    expect(submit({}, 'other frame')).toBe('unhandled')
    expect(submit(mainFrame, '😀'.repeat(65_537))).toBe('rejected')
    expect(capture?.result()).toEqual({})
    expect(submit(mainFrame, 'from page')).toBe('captured')
    expect(capture?.result()).toEqual({ clipboardText: 'from page' })
    mainFrame.url = 'https://example.test/elsewhere'
    expect(submit(mainFrame, 'after navigation')).toBe('unhandled')
    capture?.close()
    expect(submit(mainFrame, 'after click')).toBe('unhandled')
  })
})

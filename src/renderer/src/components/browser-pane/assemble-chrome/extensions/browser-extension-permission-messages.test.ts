import { describe, expect, it } from 'vitest'
import { describeBrowserExtensionAccess } from './browser-extension-permission-messages'

describe('describeBrowserExtensionAccess', () => {
  it('ranks a named site below debugger, native messaging and screen capture', () => {
    expect(
      describeBrowserExtensionAccess(
        ['history', 'desktopCapture', 'nativeMessaging', 'debugger'],
        ['https://mail.example.com/*']
      )
    ).toEqual([
      'Access the page debugger backend',
      'Communicate with cooperating native applications',
      'Capture content of your screen',
      'Read and change your data on mail.example.com',
      'Read and change your browsing history'
    ])
  })

  it('keeps all-sites access first', () => {
    expect(describeBrowserExtensionAccess(['debugger'], ['<all_urls>'])[0]).toBe(
      'Read and change all your data on all websites'
    )
  })
})

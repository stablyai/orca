import { describe, expect, it } from 'vitest'
import { mobileNativeChatPasteText } from './mobile-native-chat-composer-paste'

function paste(data: Record<string, string>, imageTypes: string[] = []) {
  const file = new File([], 'shot.png')
  return {
    clipboardData: {
      items: imageTypes.map((type) => ({ type, getAsFile: () => file })),
      files: imageTypes.length > 0 ? [file] : [],
      getData: (format: string) => data[format] ?? ''
    }
  }
}

describe('mobileNativeChatPasteText', () => {
  it('reads links from a URL-only copy, never an image source, and keeps plain text', () => {
    const url = 'https://github.com/stablyai/orca/issues/1'
    expect(mobileNativeChatPasteText(paste({ 'text/uri-list': `# copied\r\n${url}\r\n` }))).toBe(
      url
    )
    expect(mobileNativeChatPasteText(paste({ 'text/uri-list': url }, ['image/png']), true)).toBe('')
    expect(mobileNativeChatPasteText(paste({ 'text/uri-list': url }, ['image/png']))).toBe('')
    expect(mobileNativeChatPasteText(paste({ 'text/plain': 'a\r\nb', 'text/uri-list': url }))).toBe(
      'a\r\nb'
    )
  })
})

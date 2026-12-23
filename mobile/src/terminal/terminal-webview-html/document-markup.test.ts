import { describe, expect, it } from 'vitest'
import { MobileFileTooLargeError } from '../../platform/media-picking/media-picker-contract'
import { uploadPickedNativeChatFiles } from '../../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'
import { xtermWebViewSource } from '../document/native-terminal-html'
import { DEFAULT_TERMINAL_FONT_STYLE } from '../preferences/terminal-font-style'
import { TERMINAL_DOCUMENT_MARKUP, terminalDocumentMarkup } from './document-markup'

describe('terminal webview labels and media-picker fileName (P1b-2)', () => {
  it('renders English default labels and escapes custom labels in terminal webview HTML', () => {
    expect(TERMINAL_DOCUMENT_MARKUP).toContain('<button id="sel-menu-copy">Copy</button>')
    expect(TERMINAL_DOCUMENT_MARKUP).toContain('<button id="sel-menu-all">Select all</button>')

    const escaped = terminalDocumentMarkup({ copy: '複製 & <Copy>', selectAll: '全選 "All"' })
    expect(escaped).toContain('<button id="sel-menu-copy">複製 &amp; &lt;Copy&gt;</button>')
    expect(escaped).toContain('<button id="sel-menu-all">全選 &quot;All&quot;</button>')

    const { html } = xtermWebViewSource({
      textScale: 1,
      fontStyle: DEFAULT_TERMINAL_FONT_STYLE,
      shown: true,
      selectionLabels: { copy: '複製', selectAll: '全選' }
    })
    expect(html).toContain('<button id="sel-menu-copy">複製</button>')
    expect(html).toContain('<button id="sel-menu-all">全選</button>')
  })

  it('preserves MobileFileTooLargeError.fileName and English message byte-identically', async () => {
    const named = new MobileFileTooLargeError('video.mov')
    expect(named.fileName).toBe('video.mov')
    expect(named.name).toBe('MobileFileTooLargeError')

    const unnamed = new MobileFileTooLargeError(null)
    expect(unnamed.fileName).toBeNull()

    const errors: string[] = []
    const failingPick = (error: Error) => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(error)
      })
    })
    await uploadPickedNativeChatFiles({
      picked: failingPick(named),
      upload: async () => {
        throw new Error('unexpected')
      },
      nextId: () => '1',
      onPicked: () => {},
      onStored: () => {},
      onFailed: () => {},
      onError: (msg) => errors.push(msg)
    })
    await uploadPickedNativeChatFiles({
      picked: failingPick(unnamed),
      upload: async () => {
        throw new Error('unexpected')
      },
      nextId: () => '2',
      onPicked: () => {},
      onStored: () => {},
      onFailed: () => {},
      onError: (msg) => errors.push(msg)
    })
    expect(errors).toEqual([named.message, unnamed.message])
  })
})

// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { nativeChatPromptExtensions } from '../native-chat-prompt-extensions'
import { promptText } from '../native-chat-prompt-document'
import { FILE_REFERENCE_NODE } from '../native-chat-prompt-document-text'
import { promptTextIndex } from './native-chat-composer-text-index'

describe('composer prompt text index', () => {
  it('maps every text offset to its document position and back, across lines and pills', () => {
    const editor = new Editor({
      extensions: nativeChatPromptExtensions(),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '- [ ] task' }] },
          { type: 'paragraph' },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see ' },
              { type: FILE_REFERENCE_NODE, attrs: { token: '@src/a.ts', path: 'src/a.ts' } },
              { type: 'text', text: ' now' }
            ]
          }
        ]
      }
    })
    const { doc } = editor.state
    const index = promptTextIndex(doc)!
    expect(index.text).toBe(promptText(doc))
    const pill = { from: index.text.indexOf('@src'), to: index.text.indexOf(' now') }
    for (let offset = 0; offset <= index.text.length; offset++) {
      const position = index.position(offset)
      // A text offset names the character after it; inside a pill's token it snaps past the pill.
      expect(index.offset(position)).toBe(offset > pill.from && offset < pill.to ? pill.to : offset)
      expect(promptText(doc, 0, position).length).toBe(index.offset(position))
    }
    expect(index.line(index.text.indexOf('see'))).toBe(2)
    editor.destroy()
  })
})

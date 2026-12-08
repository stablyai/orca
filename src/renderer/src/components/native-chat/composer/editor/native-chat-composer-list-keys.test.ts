import type { KeyboardEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { handleNativeChatListKey } from './native-chat-composer-list-keys'
import {
  applyNativeChatTextEdits,
  type NativeChatTextChange
} from './native-chat-markdown-list-lines'

describe('composer list keys', () => {
  it('leaves Cmd/Ctrl+B alone at a collapsed caret', () => {
    let text = 'ab'
    let prevented = false
    const mac = isMacPlatform()
    const event = {
      key: 'b',
      metaKey: mac,
      ctrlKey: !mac,
      altKey: false,
      shiftKey: false,
      preventDefault(): void {
        prevented = true
      }
    } as KeyboardEvent<HTMLElement>
    const input: NativeChatComposerInput = {
      get value() {
        return text
      },
      selectionStart: 1,
      selectionEnd: 1,
      disabled: false,
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      applyTextChange(change: NativeChatTextChange): boolean {
        text = applyNativeChatTextEdits(text, change.edits)
        return true
      }
    }
    expect(handleNativeChatListKey(event, input)).toBe(false)
    expect(text).toBe('ab')
    expect(prevented).toBe(false)
  })
})

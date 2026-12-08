import { describe, expect, it } from 'vitest'
import { isLinkEditCancelShortcut } from '@/components/editor/rich-markdown/links/RichMarkdownLinkBubble'
import { shouldFocusNativeChatInputForPaste } from '@/components/native-chat/composer/focus/native-chat-typing-redirect'
import { firesNativePasteEvent } from '@/components/terminal-pane/clipboard/terminal-clipboard-event-paste'
import { matchSearchNavigate } from '@/components/terminal-pane/input/keyboard/terminal-keyboard-shortcut-matching'
import type { KeybindingPlatform } from '../../../../shared/keybindings/types'

const NON_MAC_PLATFORMS: readonly KeybindingPlatform[] = ['win32', 'linux']

// Russian layout: the typed Cyrillic letter arrives in key, the physical Latin key in code.
function russianCtrl(key: string, code: string) {
  return { key, code, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }
}

describe.each(NON_MAC_PLATFORMS)(
  'hand-written Ctrl+letter on a Russian layout (%s)',
  (platform) => {
    it('steps terminal search with Ctrl+G', () => {
      const searchState = { query: 'error', caseSensitive: false, regex: false }
      expect(matchSearchNavigate(russianCtrl('п', 'KeyG'), platform, true, searchState)).toBe(
        'next'
      )
    })

    it('cancels link editing with Ctrl+K', () => {
      expect(isLinkEditCancelShortcut(russianCtrl('л', 'KeyK'), platform)).toBe(true)
    })

    it('focuses the native chat input for Ctrl+V', () => {
      const event = { ...russianCtrl('м', 'KeyV'), defaultPrevented: false, target: null }
      expect(shouldFocusNativeChatInputForPaste(event, platform)).toBe(true)
    })
  }
)

it('suppresses the terminal native paste for Ctrl+V, Ctrl+Shift+V and Shift+Insert', () => {
  const ctrlV = {
    key: 'v',
    code: 'KeyV',
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false
  }
  expect(firesNativePasteEvent(ctrlV, false)).toBe(true)
  expect(firesNativePasteEvent({ ...ctrlV, key: 'V', shiftKey: true }, false)).toBe(true)
  expect(
    firesNativePasteEvent(
      { ...ctrlV, key: 'Insert', code: 'Insert', ctrlKey: false, shiftKey: true },
      false
    )
  ).toBe(true)
  expect(firesNativePasteEvent(russianCtrl('м', 'KeyV'), false)).toBe(true)
})

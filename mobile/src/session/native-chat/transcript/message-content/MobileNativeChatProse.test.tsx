import { createElement } from 'react'
import { View } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { TextAttachmentActions } from '../message-actions/MobileNativeChatTextAttachmentActions'
import { Prose, userProseText } from './MobileNativeChatProse'

vi.mock('react-native', () => ({
  Image: 'Image',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../../../../platform/text-selection/inline-text-selection', () => ({
  INLINE_TEXT_SELECTION: false
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../preferences/native-chat-text-settings', () => ({
  useNativeChatProseText: () => ({ textScale: 1, lineSpacing: 1 })
}))
vi.mock('./MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: ({ content }: { content: string }) =>
    createElement('MobileNativeChatMarkdown', { content })
}))
vi.mock('../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate', () => ({
  MobileMarkdownRemoteImageGate: 'MobileMarkdownRemoteImageGate'
}))

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function userMessage(text: string, drawnMarkdown?: string): NativeChatMessage {
  return {
    id: 'msg-1',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }],
    ...(drawnMarkdown !== undefined ? { drawnMarkdown } : {})
  }
}

describe('MobileNativeChatProse sent text attachments', () => {
  it('hides carded attachment paths in user prose while keeping the card and copy text intact', () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    const message = userMessage(raw)
    const proseProps = userProseText(message, raw)
    expect(proseProps).toEqual({ text: 'sorry heres the full one' })

    act(() => {
      renderer = create(
        <View>
          <Prose block={message.blocks[0]!} userMessage fontScale={1} {...proseProps} />
          <TextAttachmentActions text={raw} pastedText="Pasted text" />
        </View>
      )
    })

    const markdownNodes = renderer!.root.findAll(
      (node) => String(node.type) === 'MobileNativeChatMarkdown'
    )
    expect(markdownNodes).toHaveLength(1)
    expect(markdownNodes[0]!.props.content).toBe('sorry heres the full one')

    const actionButtons = renderer!.root.findAll(
      (node) => node.props?.accessibilityRole === 'button'
    )
    expect(actionButtons).toHaveLength(1)
    expect(actionButtons[0]!.children).toEqual(['quarterly report 2.pdf'])

    expect(mobileNativeChatDisplayCopyText(message)).toBe(raw)
  })

  it('omits empty prose for a file-only message and shows only the attachment action', () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf"'
    const message = userMessage(raw)
    const proseProps = userProseText(message, raw)
    expect(proseProps).toEqual({ text: '' })

    act(() => {
      renderer = create(
        <View>
          <Prose block={message.blocks[0]!} userMessage fontScale={1} {...proseProps} />
          <TextAttachmentActions text={raw} pastedText="Pasted text" />
        </View>
      )
    })

    const markdownNodes = renderer!.root.findAll(
      (node) => String(node.type) === 'MobileNativeChatMarkdown'
    )
    expect(markdownNodes).toHaveLength(0)

    const actionButtons = renderer!.root.findAll(
      (node) => node.props?.accessibilityRole === 'button'
    )
    expect(actionButtons).toHaveLength(1)
    expect(actionButtons[0]!.children).toEqual(['quarterly report 2.pdf'])
    expect(mobileNativeChatDisplayCopyText(message)).toBe(raw)
  })

  it('handles several files and keeps mentions without cards', () => {
    const raw =
      '@"/Users/alex/Downloads/a 1.pdf" @"/Users/alex/Downloads/b 2.pdf" compare with @src/app.ts and `@"/Users/alex/Downloads/c 3.pdf"`'
    const message = userMessage(raw)
    expect(userProseText(message, raw)).toEqual({
      text: 'compare with @src/app.ts and `@"/Users/alex/Downloads/c 3.pdf"`'
    })
  })
})

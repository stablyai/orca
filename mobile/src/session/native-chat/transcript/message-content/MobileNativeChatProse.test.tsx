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
  Platform: { OS: 'android' },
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

function renderSent(raw: string): NativeChatMessage {
  const message: NativeChatMessage = {
    id: 'msg-1',
    role: 'user',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text: raw }]
  }
  act(() => {
    renderer = create(
      <View>
        <Prose
          block={message.blocks[0]!}
          userMessage
          fontScale={1}
          {...userProseText(message, raw)}
        />
        <TextAttachmentActions text={raw} pastedText="Pasted text" />
      </View>
    )
  })
  return message
}

describe('MobileNativeChatProse sent text attachments', () => {
  it('hides carded attachment paths in user prose while keeping the action and copy text intact', () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    const message = renderSent(raw)

    const markdown = renderer!.root.findAll(
      (node) => String(node.type) === 'MobileNativeChatMarkdown'
    )
    expect(markdown.map((node) => node.props.content)).toEqual(['sorry heres the full one'])
    expect(
      renderer!.root
        .findAll(
          (node) => typeof node.type === 'string' && node.props?.accessibilityRole === 'button'
        )
        .map((node) => node.props.accessibilityLabel)
    ).toEqual(['quarterly report 2.pdf'])
    expect(mobileNativeChatDisplayCopyText(message)).toBe(raw)
  })

  it('omits empty prose for a file-only message and shows only the attachment action', () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf"'
    const message = renderSent(raw)

    expect(
      renderer!.root.findAll((node) => String(node.type) === 'MobileNativeChatMarkdown')
    ).toHaveLength(0)
    expect(
      renderer!.root
        .findAll(
          (node) => typeof node.type === 'string' && node.props?.accessibilityRole === 'button'
        )
        .map((node) => node.props.accessibilityLabel)
    ).toEqual(['quarterly report 2.pdf'])
    expect(mobileNativeChatDisplayCopyText(message)).toBe(raw)
  })
})

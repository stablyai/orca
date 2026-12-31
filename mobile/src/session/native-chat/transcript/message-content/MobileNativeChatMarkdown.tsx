import type { ComponentProps } from 'react'
import { nativeChatMarkdownSource } from '#shared/native-chat/native-chat-markdown-source'
import { MobileMarkdown } from '../../../../components/markdown/MobileMarkdown'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'

/** Chat markdown: generic markdown with the chat's file opener, so file paths in any chat text open,
 *  and desktop chat's math delimiters. */
export function MobileNativeChatMarkdown(
  props: Omit<ComponentProps<typeof MobileMarkdown>, 'onOpenFile' | 'chatMath' | 'emojiShortcodes'>
): React.JSX.Element {
  return (
    <MobileMarkdown
      {...props}
      content={nativeChatMarkdownSource(props.content ?? '', props.growing ?? false)}
      chatMath
      emojiShortcodes
      onOpenFile={useMobileNativeChatOpenFile()}
    />
  )
}

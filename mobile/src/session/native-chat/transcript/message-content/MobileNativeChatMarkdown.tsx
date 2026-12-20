import { MobileMarkdown } from '../../../../components/markdown/MobileMarkdown'
import { useContext, type ComponentProps } from 'react'
import {
  MobileNativeChatFileLinkMenuContext,
  useMobileNativeChatOpenFile
} from '../../links/mobile-native-chat-open-file-context'

/** Chat markdown: generic markdown with the chat's file opener and held-link actions, so file paths
 *  in any chat text open, and desktop chat's math delimiters. */
export function MobileNativeChatMarkdown(
  props: Omit<ComponentProps<typeof MobileMarkdown>, 'onOpenFile' | 'onLongPressFile' | 'chatMath'>
): React.JSX.Element {
  return (
    <MobileMarkdown
      {...props}
      chatMath
      onOpenFile={useMobileNativeChatOpenFile()}
      onLongPressFile={useContext(MobileNativeChatFileLinkMenuContext)}
    />
  )
}

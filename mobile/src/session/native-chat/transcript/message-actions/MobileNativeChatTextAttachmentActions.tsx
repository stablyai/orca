import { memo, useMemo } from 'react'
import { Text } from '../../../../ui/components/Text'
import {
  nativeChatAttachmentPaths,
  chatTextAttachmentName
} from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'

export const TextAttachmentActions = memo(function TextAttachmentActions(props: {
  text: string
  pastedText: string
}) {
  const { text, pastedText } = props
  const onOpenFile = useMobileNativeChatOpenFile()
  const paths = useMemo(() => nativeChatAttachmentPaths(text), [text])
  return paths.map((path) => (
    <Text
      key={path}
      accessibilityRole="button"
      onPress={() => onOpenFile?.(path)}
      variant="caption"
      tone="muted"
    >
      {chatTextAttachmentName(path, pastedText)}
    </Text>
  ))
})

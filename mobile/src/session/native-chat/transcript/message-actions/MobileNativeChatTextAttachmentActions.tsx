import { memo, useMemo } from 'react'
import { Text } from 'react-native'
import {
  nativeChatAttachmentPaths,
  chatTextAttachmentName
} from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

export const TextAttachmentActions = memo(function TextAttachmentActions(props: {
  text?: string
  pastedText?: string
  paths?: readonly string[]
}) {
  const styles = useThemedStyles(stylesSheet)
  const { text, pastedText, paths: knownPaths } = props
  const onOpenFile = useMobileNativeChatOpenFile()
  const paths = useMemo(
    () => knownPaths ?? nativeChatAttachmentPaths(text ?? ''),
    [knownPaths, text]
  )
  return paths.map((path) => (
    <Text
      key={path}
      accessibilityRole="button"
      onPress={() => onOpenFile?.(path)}
      style={styles.agentAttribution}
    >
      {chatTextAttachmentName(path, pastedText)}
    </Text>
  ))
})

import { memo, useMemo } from 'react'
import { View } from 'react-native'
import {
  nativeChatAttachmentPaths,
  chatTextAttachmentName
} from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatFileCard } from './MobileNativeChatFileCard'

export const TextAttachmentActions = memo(function TextAttachmentActions({
  text,
  pastedText,
  fontScale
}: {
  text: string
  pastedText: string
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const paths = useMemo(() => nativeChatAttachmentPaths(text), [text])
  return paths.length > 0 ? (
    <View style={styles.files}>
      {paths.map((path) => (
        <MobileNativeChatFileCard
          key={path}
          path={path}
          name={chatTextAttachmentName(path, pastedText)}
          fontScale={fontScale}
        />
      ))}
    </View>
  ) : null
})

const stylesSheet = themedStyleSheet(() => ({
  files: { gap: spacing.sm, marginVertical: spacing.xs }
}))

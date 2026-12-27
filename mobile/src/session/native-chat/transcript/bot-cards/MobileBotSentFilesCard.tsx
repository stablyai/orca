import { Pressable, Text, View } from 'react-native'
import { FileText } from 'lucide-react-native'
import {
  botSentFileKinds,
  type BotSentFiles
} from '../../../../../../src/shared/bots/connectors/bot-sent-files-card'
import { nativeChatFileType } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { composerAttachmentStylesSheet } from '../../composer/attachments/MobileNativeChatComposerAttachments'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { ImageAttachment } from '../message-content/MobileNativeChatImageAttachment'
import { Prose } from '../message-content/MobileNativeChatProse'
import type { MobileBotCardContext } from './mobile-native-chat-bot-cards'

// The composer's file card, tall enough for a whole name.
const WHOLE_NAME = {
  alignSelf: 'flex-start',
  height: 'auto',
  maxWidth: '100%',
  paddingVertical: 8
} as const

/** What a bot sent to its chat app mid-turn: its words, then the files as cards. */
export function MobileBotSentFilesCard({
  sent,
  context: { cardId, fontScale, onLongPress }
}: {
  sent: BotSentFiles
  context: MobileBotCardContext
}): React.JSX.Element {
  const styles = useThemedStyles(composerAttachmentStylesSheet)
  const colors = useMobileColors()
  const openFile = useMobileNativeChatOpenFile()
  const { words } = sent
  const { images, files } = botSentFileKinds(sent)
  const press = { fontScale, onLongPress }
  return (
    <View style={{ gap: spacing.sm }}>
      {words ? (
        <Prose rowKey={cardId} block={{ type: 'text', text: words }} text={words} {...press} />
      ) : null}
      {images.map((image) => (
        <ImageAttachment key={image.key} block={image} {...press} />
      ))}
      {files.map(({ key, name, path }) => {
        const open = path && openFile ? () => openFile(path) : undefined
        return (
          <Pressable
            key={key}
            accessibilityRole={open ? 'button' : 'text'}
            onPress={open}
            onLongPress={onLongPress}
            style={({ pressed }) => [styles.fileCard, WHOLE_NAME, open && pressed && pressedStyle]}
          >
            <View style={styles.fileIcon}>
              <FileText size={17} color={colors.textSecondary} strokeWidth={2} />
            </View>
            <View style={styles.fileText}>
              <Text style={[styles.fileName, { fontSize: 13 * fontScale }]}>{name}</Text>
              <Text style={styles.fileMeta}>{nativeChatFileType(name)}</Text>
            </View>
          </Pressable>
        )
      })}
    </View>
  )
}

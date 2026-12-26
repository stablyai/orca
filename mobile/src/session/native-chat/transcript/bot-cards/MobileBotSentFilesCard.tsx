import { View } from 'react-native'
import {
  botSentFileKinds,
  type BotSentFiles
} from '../../../../../../src/shared/bots/connectors/bot-sent-files'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatFileCard } from '../message-actions/MobileNativeChatFileCard'
import { ImageAttachment } from '../message-content/MobileNativeChatImageAttachment'
import { Prose } from '../message-content/MobileNativeChatProse'

/** What a bot sent to its chat app mid-turn: its words, then the files as cards. */
export function MobileBotSentFilesCard({
  sent,
  cardId,
  fontScale
}: {
  sent: BotSentFiles
  cardId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const { images, files } = botSentFileKinds(sent)
  return (
    <View style={styles.stack}>
      {sent.words ? (
        <Prose
          rowKey={cardId}
          block={{ type: 'text', text: sent.words }}
          text={sent.words}
          fontScale={fontScale}
        />
      ) : null}
      {images.map((image) => (
        <ImageAttachment key={image.path} block={image} fontScale={fontScale} />
      ))}
      {files.map(({ name, path }, index) => (
        <MobileNativeChatFileCard
          key={path ?? `${index}:${name}`}
          name={name}
          path={path}
          fontScale={fontScale}
        />
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({ stack: { gap: spacing.sm } }))

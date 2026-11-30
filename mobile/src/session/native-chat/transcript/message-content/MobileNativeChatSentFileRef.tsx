import { View } from 'react-native'
import { IMAGE_FILE_EXTENSIONS } from '../../../../../../src/shared/file-preview/image-mime-types'
import { mobileAttachmentExtension } from '../../../../files/attachments/mobile-attachment-file-kind'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatFileChip } from '../message-actions/MobileNativeChatFileChip'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(
  IMAGE_FILE_EXTENSIONS.map((extension) => extension.slice(1)).concat([
    'heic',
    'heif',
    'avif',
    'tif',
    'tiff',
    'jfif'
  ])
)

/** A pasted or picked document, video or archive is not an image: it gets a file chip, not a thumbnail. */
export function nonImageFileRef(ref: string | undefined): string | null {
  const extension = ref ? mobileAttachmentExtension(ref) : null
  const isFile =
    ref !== undefined &&
    extension !== null &&
    !IMAGE_EXTENSIONS.has(extension) &&
    !/^(?:data|https?):/i.test(ref)
  return isFile ? ref : null
}

export function SentFileRef({ path }: { path: string }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.sentFiles}>
      <MobileNativeChatFileChip
        path={path}
        pastedText={t('chat.textAttachmentPreview.pastedText', 'Pasted text')}
      />
    </View>
  )
}

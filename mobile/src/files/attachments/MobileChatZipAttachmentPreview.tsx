import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, Share } from 'lucide-react-native'
import { attachmentTextChunkSchema } from '../../../../src/shared/attachment-text/attachment-text-source'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useThemedStyles } from '../../theme/themed-styles'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { MobileFilePreviewShareStatus } from '../preview/MobileFilePreviewShareStatus'
import { formatPreviewByteLength } from '../preview/mobile-file-preview-response'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useMobileFilePreviewShare } from '../preview/use-mobile-file-preview-share'
import { useMobileChatAttachmentReader } from './mobile-chat-attachment-read'

export function MobileChatZipAttachmentPreview({ hostId, path }: { hostId: string; path: string }) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const router = useWorkspaceRouteHandoff()
  const { client, state } = useWorkspaceClient(hostId)
  const read = useMobileChatAttachmentReader(client, state)
  const name = chatTextAttachmentName(path)
  const fileType = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? 'zip').toUpperCase()
  const share = useMobileFilePreviewShare(path, undefined, name, '', path)
  const [size, setSize] = useState<number | null>(null)
  useEffect(() => {
    if (!client || state !== 'connected') {
      return
    }
    const controller = new AbortController()
    void read({ path, offset: 0, length: 1 }, controller.signal).then(
      (result) => {
        const chunk = attachmentTextChunkSchema.safeParse(result)
        if (chunk.success && !controller.signal.aborted) {
          setSize(chunk.data.size)
        }
      },
      () => {}
    )
    return () => controller.abort()
  }, [client, path, read, state])

  return (
    <SafeAreaView edges={['bottom']} style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.header}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={() => router.back()}
            />
          }
          trailing={
            share ? (
              <NavBarButton
                icon={Share}
                accessibilityLabel={t('files.fileExplorerRowActions.share', 'Share')}
                disabled={share.busy}
                onPress={share.onPress}
              />
            ) : undefined
          }
          title={name}
          subtitle={
            size === null ? fileType : `${fileType} · ${formatPreviewByteLength(size, t, locale)}`
          }
        />
      </SafeAreaView>
      {share ? <MobileFilePreviewShareStatus {...share} /> : null}
      <View style={styles.state}>
        <Text style={styles.stateText}>
          {share
            ? t('chat.attachmentPreview.zipShare', 'Use Share to save or send this ZIP file.')
            : t(
                'chat.attachmentPreview.zipUpdateRequired',
                'Update Orca Mobile to share this ZIP file, or open {{name}} on your computer.',
                { name }
              )}
        </Text>
      </View>
    </SafeAreaView>
  )
}

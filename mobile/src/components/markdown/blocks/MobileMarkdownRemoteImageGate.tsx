import { useContext, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ExternalLink, Image as ImageIcon } from 'lucide-react-native'
import type { RemoteChatImageUrl } from '../../../../../src/shared/native-chat/media/remote-chat-image-url'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { pressedStyle, radii } from '../../../theme/mobile-theme'
import { themedStyles, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

export function MobileMarkdownRemoteImageGate({
  remote,
  alt,
  renderLoaded
}: {
  remote: RemoteChatImageUrl
  alt?: string
  renderLoaded: () => ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(gateStylesSheet)
  const t = useMobileTranslation()
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)

  if (remote.kind === 'https' && loadedUrl === remote.url) {
    return <>{renderLoaded()}</>
  }

  const trimmedAlt = alt?.trim() ?? ''
  const actionLabel =
    remote.kind === 'https'
      ? t('markdown.remoteImage.load', 'Load image')
      : t('markdown.remoteImage.openInBrowser', 'Open in browser')
  const accessibilityLabel = trimmedAlt
    ? `${actionLabel}: ${trimmedAlt} (${remote.displayHost})`
    : `${actionLabel}: ${remote.displayHost}`

  return (
    <Pressable
      accessibilityRole={remote.kind === 'https' ? 'button' : 'link'}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.chip, pressed && pressedStyle]}
      onPress={() => {
        if (remote.kind === 'https') {
          setLoadedUrl(remote.url)
        } else {
          onOpenLink(remote.url)
        }
      }}
    >
      <ImageIcon size={15} color={colors.textSecondary} strokeWidth={2} />
      <View style={styles.meta}>
        {trimmedAlt ? (
          <Text style={styles.alt} numberOfLines={1}>
            {trimmedAlt}
          </Text>
        ) : null}
        <Text style={styles.host} numberOfLines={1}>
          {remote.displayHost}
        </Text>
      </View>
      <View style={styles.action}>
        {remote.kind === 'http' ? (
          <ExternalLink size={12} color={colors.textPrimary} strokeWidth={2} />
        ) : null}
        <Text style={styles.actionText}>{actionLabel}</Text>
      </View>
    </Pressable>
  )
}

const gateStylesSheet = themedStyles((colors) =>
  StyleSheet.create({
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      alignSelf: 'flex-start',
      maxWidth: '100%',
      marginVertical: 4,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: radii.tile,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderSubtle,
      backgroundColor: colors.chatPanel
    },
    meta: {
      flexShrink: 1,
      minWidth: 0
    },
    alt: {
      fontSize: 12,
      lineHeight: 16,
      color: colors.textPrimary
    },
    host: {
      fontSize: 11,
      lineHeight: 15,
      color: colors.textSecondary
    },
    action: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radii.mark,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderSubtle
    },
    actionText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: colors.textPrimary
    }
  })
)

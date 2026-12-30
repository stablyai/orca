import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ExternalLink, Image as ImageIcon } from 'lucide-react-native'
import {
  approveRemoteChatImageUrl,
  isApprovedRemoteChatImageUrl,
  type RemoteChatImageUrl
} from '../../../../../src/shared/native-chat/media/remote-chat-image-url'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { MarkdownTableContext } from './MobileMarkdownEdgeFadeScroll'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { pressedStyle, radii } from '../../../theme/mobile-theme'
import { themedStyles, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { CopyIcon } from '../../code-presentation/CopyIcon'

export function MobileMarkdownRemoteImageGate({
  remote,
  alt,
  approvalScope = 'chat',
  renderLoaded
}: {
  remote: RemoteChatImageUrl
  alt?: string
  approvalScope?: 'chat' | 'instance'
  renderLoaded: () => ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const inTable = useContext(MarkdownTableContext)
  const styles = useThemedStyles(gateStylesSheet)
  const t = useMobileTranslation()
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  const clipboard = useClipboardWriter()
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        clearTimeout(copyTimer.current)
      }
    }
  }, [])

  if (
    remote.kind === 'https' &&
    (loadedUrl === remote.url ||
      (approvalScope === 'chat' && isApprovedRemoteChatImageUrl(remote.url)))
  ) {
    return <>{renderLoaded()}</>
  }

  const trimmedAlt = alt?.trim() ?? ''
  const actionLabel =
    remote.kind === 'https'
      ? t('markdown.remoteImage.load', 'Load image')
      : t('markdown.remoteImage.openInBrowser', 'Open in browser')
  const copyLabel = copied
    ? t('markdown.remoteImage.copied', 'Copied URL')
    : t('markdown.remoteImage.copyUrl', 'Copy image URL')
  const accessibilityLabel = trimmedAlt
    ? `${actionLabel}: ${trimmedAlt} (${remote.displayHost})`
    : `${actionLabel}: ${remote.displayHost}`

  const handleCopy = (): void => {
    void clipboard
      .writeText(remote.url)
      .then(() => {
        setCopied(true)
        if (copyTimer.current !== null) {
          clearTimeout(copyTimer.current)
        }
        copyTimer.current = setTimeout(() => {
          setCopied(false)
          copyTimer.current = null
        }, 1500)
      })
      .catch(() => {})
  }

  return (
    <View style={styles.chip}>
      <Pressable
        accessibilityRole={remote.kind === 'https' ? 'button' : 'link'}
        accessibilityLabel={accessibilityLabel}
        style={({ pressed }) => [
          styles.primary,
          inTable && styles.tablePrimary,
          pressed && pressedStyle
        ]}
        onPress={() => {
          if (remote.kind === 'https') {
            if (approvalScope === 'chat') {
              approveRemoteChatImageUrl(remote.url)
            }
            setLoadedUrl(remote.url)
          } else {
            onOpenLink(remote.url)
          }
        }}
      >
        {!inTable && <ImageIcon size={15} color={colors.textSecondary} strokeWidth={2} />}
        <View style={styles.meta}>
          {trimmedAlt ? (
            <Text style={styles.alt} numberOfLines={1}>
              {trimmedAlt}
            </Text>
          ) : null}
          <Text style={styles.host} numberOfLines={inTable ? undefined : 1}>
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
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copyLabel}
        style={({ pressed }) => [styles.copyButton, pressed && pressedStyle]}
        onPress={handleCopy}
      >
        <CopyIcon
          copied={copied}
          copiedColor={colors.textPrimary}
          size={14}
          color={colors.textSecondary}
          strokeWidth={2}
        />
      </Pressable>
    </View>
  )
}

const gateStylesSheet = themedStyles((colors) =>
  StyleSheet.create({
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      alignSelf: 'flex-start',
      maxWidth: '100%',
      marginVertical: 4,
      paddingLeft: 10,
      paddingRight: 6,
      paddingVertical: 5,
      borderRadius: radii.tile,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.borderSubtle,
      backgroundColor: colors.chatPanel
    },
    primary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexShrink: 1,
      minWidth: 0,
      paddingVertical: 2
    },
    // The chip sizes to its contents. A zero flex basis leaves the load button no width in Yoga.
    tablePrimary: { flexDirection: 'column', alignItems: 'stretch' },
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
      flexShrink: 1,
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: colors.textPrimary
    },
    copyButton: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radii.mark
    }
  })
)

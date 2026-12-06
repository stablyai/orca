import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { Check, Copy, ExternalLink, Image as ImageIcon } from 'lucide-react-native'
import {
  approveRemoteChatImageUrl,
  isApprovedRemoteChatImageUrl,
  type RemoteChatImageUrl
} from '../../../../../src/shared/native-chat/media/remote-chat-image-url'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { Pressable, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { markdownPressed } from '../mobile-markdown-styles'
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  const clipboard = useClipboardWriter()
  const [loadedUrl, setLoadedUrl] = useState<string | null>(() =>
    remote.kind === 'https' && isApprovedRemoteChatImageUrl(remote.url) ? remote.url : null
  )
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
    (loadedUrl === remote.url || isApprovedRemoteChatImageUrl(remote.url))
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
    <View
      className="my-1 max-w-full flex-row items-center gap-1 self-start rounded-md border-separator bg-card py-1 pr-2 pl-3"
      style={HAIRLINE_BORDER}
    >
      <Pressable
        accessibilityRole={remote.kind === 'https' ? 'button' : 'link'}
        accessibilityLabel={accessibilityLabel}
        className="min-w-0 shrink flex-row items-center gap-2 py-0.5"
        style={({ pressed }) => pressed && markdownPressed}
        onPress={() => {
          if (remote.kind === 'https') {
            approveRemoteChatImageUrl(remote.url)
            setLoadedUrl(remote.url)
          } else {
            onOpenLink(remote.url)
          }
        }}
      >
        <Icon icon={ImageIcon} size={16} color={colors.mutedForeground} />
        <View className="min-w-0 shrink">
          {trimmedAlt ? (
            <Text variant="caption" numberOfLines={1}>
              {trimmedAlt}
            </Text>
          ) : null}
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {remote.displayHost}
          </Text>
        </View>
        <View
          className="flex-row items-center gap-1 rounded-sm border-separator px-2 py-1"
          style={HAIRLINE_BORDER}
        >
          {remote.kind === 'http' ? (
            <Icon icon={ExternalLink} size={16} color={colors.foreground} />
          ) : null}
          <Text variant="caption" weight="medium">
            {actionLabel}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copyLabel}
        className="size-8 items-center justify-center rounded-sm"
        style={({ pressed }) => pressed && markdownPressed}
        onPress={handleCopy}
      >
        {copied ? (
          <Icon icon={Check} size={16} color={colors.foreground} />
        ) : (
          <Icon icon={Copy} size={16} color={colors.mutedForeground} />
        )}
      </Pressable>
    </View>
  )
}

const HAIRLINE_BORDER = { borderWidth: StyleSheet.hairlineWidth } as const

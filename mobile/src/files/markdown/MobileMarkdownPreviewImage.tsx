import { useEffect, useState } from 'react'
import { Image } from 'react-native'
import { ImageFadeIn } from '../../components/motion/ImageFadeIn'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { MobileImageViewer } from '../media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { loadMarkdownPreviewImage } from './mobile-markdown-image-source'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type Props = {
  client: MobileFilePreviewRpcSender | null
  worktreeId: string
  documentPath: string
  href: string
  alt: string
}

export function MobileMarkdownPreviewImage({ client, worktreeId, documentPath, href, alt }: Props) {
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const [load, setLoad] = useState<{ uri?: string; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const [aspectRatio, setAspectRatio] = useState(16 / 9)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    let cancelled = false
    void loadMarkdownPreviewImage(client, worktreeId, documentPath, href).then(
      (uri) => {
        if (!cancelled) {
          setLoad({ uri })
          Image.getSize(
            uri,
            (width, height) => {
              if (!cancelled && width > 0 && height > 0) {
                setAspectRatio(width / height)
              }
            },
            () => {}
          )
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setLoad({
            error:
              error instanceof Error
                ? error.message
                : translate('files.markdownPreviewImage.loadFailed', 'Unable to load image')
          })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [client, worktreeId, documentPath, href, attempt])

  return (
    <View className="gap-1">
      {load.error ? (
        <MobileLoadErrorState
          error={load.error}
          onRetry={() => {
            setLoad({})
            setAttempt((value) => value + 1)
          }}
        />
      ) : (
        <Pressable
          disabled={!load.uri}
          onPress={() => setExpanded(true)}
          accessibilityRole="button"
          accessibilityLabel={
            alt
              ? t('files.markdownPreviewImage.expandImage', 'Expand {{alt}}', { alt })
              : t('files.markdownPreviewImage.expandFallback', 'Expand image')
          }
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <ImageFadeIn
                uri={load.uri}
                aspectRatio={aspectRatio}
                accessibilityLabel={
                  alt || t('files.markdownPreviewImage.imageLabel', 'Markdown image')
                }
                onError={() =>
                  setLoad({
                    error: translate(
                      'files.markdownPreviewImage.loadFailed',
                      'Unable to load image'
                    )
                  })
                }
              />
            </MotionSurface>
          )}
        </Pressable>
      )}
      {alt ? (
        <Text variant="caption" tone="muted">
          {alt}
        </Text>
      ) : null}
      {expanded && load.uri ? (
        <MobileImageViewer
          uri={load.uri}
          label={alt || t('files.markdownPreviewImage.imageLabel', 'Markdown image')}
          actions={MobileImageViewerActions}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </View>
  )
}

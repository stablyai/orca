import { useContext, useState } from 'react'
import { Image, Pressable, StyleSheet, Text, View } from 'react-native'
import { Play } from 'lucide-react-native'
import { getRuntimePathBasename } from '../../../../../src/shared/file-access/cross-platform-path'
import { playableMobileFileMediaMime } from '../../../files/media/mobile-file-media'
import { MobileFileMediaPreview } from '../../../files/media/MobileFileMediaPreview'
import { refreshTerminalArtifactSourceAfterGrantFailure } from '../../../files/terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useNativeChatMediaLoad } from '../preferences/native-chat-media-load'
import {
  MobileNativeChatMediaSourceContext,
  type MobileNativeChatMediaProps
} from './mobile-native-chat-media-context'
import {
  useMobileNativeChatMediaFile,
  type MobileNativeChatMediaSource
} from './mobile-native-chat-media-file'
import {
  audioTimelineStylesSheet,
  MobileNativeChatAudioTimeline,
  MobileNativeChatWaveform
} from './MobileNativeChatAudioTimeline'
import { useMobileNativeChatVideoThumbnail } from './mobile-native-chat-video-thumbnail'

/** A player for an audio or video file a message names, or nothing while its host is unknown. */
export function MobileNativeChatMedia(props: MobileNativeChatMediaProps): React.JSX.Element | null {
  const source = useContext(MobileNativeChatMediaSourceContext)
  return source ? <MediaCard {...props} source={source} /> : null
}

function MediaCard({
  pathText,
  fontScale,
  onLongPress,
  source
}: MobileNativeChatMediaProps & { source: MobileNativeChatMediaSource }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const audioStyles = useThemedStyles(audioTimelineStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const automatic = useNativeChatMediaLoad() === 'auto'
  const [tapped, setTapped] = useState(false)
  const { file, retry } = useMobileNativeChatMediaFile(source, pathText)
  const media = file?.status === 'ready' ? file.media : null
  const load = automatic || tapped
  const thumbnail = useMobileNativeChatVideoThumbnail(source.client, load ? null : media)
  const name = getRuntimePathBasename(pathText)
  const audio = playableMobileFileMediaMime(pathText)?.startsWith('audio/') === true
  const shape = audio ? styles.audio : styles.video
  const captionSize = { fontSize: typography.metaSize * fontScale }
  const audioName = audio ? (
    <Text style={[styles.caption, styles.audioCaption, captionSize]} numberOfLines={1}>
      {name}
    </Text>
  ) : null

  if (file && !media) {
    const problem =
      file.status === 'missing'
        ? t('chat.nativeChatMedia.missing', 'File not found')
        : t('chat.nativeChatMedia.failed', "Couldn't load file")
    return (
      <Pressable
        style={({ pressed }) => [styles.frame, styles.problem, pressed && pressedStyle]}
        onPress={retry}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={`${name}. ${problem}`}
        accessibilityHint={t('chat.nativeChatProse.retryImageHint', 'Tries to load it again')}
      >
        <Text style={[styles.caption, captionSize]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[styles.detail, captionSize]}>
          {t('chat.nativeChatMedia.retry', '{{problem}} · Tap to retry', { problem })}
        </Text>
      </Pressable>
    )
  }
  if (load && media) {
    return (
      <View style={[styles.frame, shape]}>
        {audioName}
        <MobileFileMediaPreview
          media={media}
          client={source.client}
          connected={source.connected}
          title={name}
          audioPlayer={MobileNativeChatAudioTimeline}
          refreshTerminalArtifactSource={(artifact, refusal, signal) =>
            refreshTerminalArtifactSourceAfterGrantFailure(source.client, artifact, refusal, {
              refreshGrant: true,
              signal
            })
          }
        />
      </View>
    )
  }
  return (
    <Pressable
      style={({ pressed }) => [styles.frame, shape, !audio && styles.card, pressed && pressedStyle]}
      onPress={() => setTapped(true)}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={t('chat.nativeChatMedia.loadHint', 'Loads the player')}
    >
      {audioName}
      {audio ? (
        <View style={audioStyles.row}>
          <View style={audioStyles.play}>
            <Play size={18} color={colors.textPrimary} fill={colors.textPrimary} />
          </View>
          <View style={audioStyles.waveform}>
            <MobileNativeChatWaveform />
          </View>
        </View>
      ) : (
        <>
          {thumbnail ? (
            <Image
              source={{ uri: thumbnail }}
              style={StyleSheet.absoluteFill}
              resizeMode="contain"
            />
          ) : null}
          <View style={styles.play}>
            <Play size={20} color={colors.textPrimary} fill={colors.textPrimary} />
          </View>
          <Text style={[styles.caption, styles.cardCaption, captionSize]} numberOfLines={1}>
            {name}
          </Text>
        </>
      )}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    width: '100%',
    maxWidth: 480,
    overflow: 'hidden',
    borderRadius: radii.surface,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  video: { aspectRatio: 16 / 9 },
  audio: { minHeight: 80 },
  audioCaption: { paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  card: { alignItems: 'center', justifyContent: 'center' },
  play: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase
  },
  caption: { color: colors.textSecondary },
  cardCaption: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: colors.bgRaised
  },
  problem: { padding: spacing.md, gap: spacing.xs },
  detail: { color: colors.textMuted }
}))

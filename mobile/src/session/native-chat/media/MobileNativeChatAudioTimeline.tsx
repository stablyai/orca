import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Pause, Play } from 'lucide-react-native'
import {
  AUDIO_WAVEFORM_MAX_BYTES,
  audioWaveformPath,
  FLAT_AUDIO_WAVEFORM,
  formatAudioTime
} from '../../../../../src/shared/native-chat/media/audio-waveform'
import { useAudioTimeline } from '../../../../../src/shared/native-chat/media/use-audio-timeline'
import { MobileLoadErrorState } from '../../../components/feedback/MobileStateView'
import { mobileMediaBlob } from '../../../files/media/mobile-media-preview-cache'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

async function readAudioBytes(uri: string): Promise<ArrayBuffer | null> {
  const blob = mobileMediaBlob(uri)
  return blob && blob.size <= AUDIO_WAVEFORM_MAX_BYTES ? blob.arrayBuffer() : null
}

/** The waveform, filled up to `played` (0 to 1). */
export function MobileNativeChatWaveform({
  bars = FLAT_AUDIO_WAVEFORM,
  played = 0
}: {
  bars?: readonly number[]
  played?: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const path = audioWaveformPath(bars)
  return (
    <>
      {[
        { color: colors.textMuted, opacity: 0.5, clipPath: undefined },
        { color: colors.textPrimary, opacity: 1, clipPath: `inset(0 ${100 - played * 100}% 0 0)` }
      ].map((layer) => (
        <svg
          key={layer.opacity}
          aria-hidden
          viewBox="0 0 64 1"
          preserveAspectRatio="none"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', ...layer }}
        >
          <path
            d={path}
            stroke="currentColor"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ))}
    </>
  )
}

/** Play/Pause, a waveform that seeks, and the time. */
export function MobileNativeChatAudioTimeline({
  uri,
  title
}: {
  uri: string
  title: string
}): React.JSX.Element {
  const styles = useThemedStyles(audioTimelineStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [failed, setFailed] = useState(false)
  const [seekFocused, setSeekFocused] = useState(false)
  const { audioRef, audioProps, time, duration, playing, bars, toggle, seek } = useAudioTimeline(
    uri,
    readAudioBytes
  )
  if (failed) {
    return (
      <MobileLoadErrorState
        error={t(
          'files.fileMediaPreview.unsupportedCodec',
          'Unable to play this media file. Its codec may not be supported on this device.'
        )}
      />
    )
  }
  const Icon = playing ? Pause : Play
  const playLabel = playing
    ? t('chat.nativeChatMedia.pause', 'Pause')
    : t('chat.nativeChatMedia.play', 'Play')
  return (
    <View style={styles.row}>
      <audio ref={audioRef} {...audioProps} onError={() => setFailed(true)} />
      <Pressable
        style={({ pressed }) => [styles.play, pressed && pressedStyle]}
        onPress={toggle}
        accessibilityRole="button"
        accessibilityLabel={`${playLabel}: ${title}`}
      >
        <Icon size={18} color={colors.textPrimary} fill={colors.textPrimary} />
      </Pressable>
      <View style={[styles.waveform, seekFocused && styles.waveformFocused]}>
        <MobileNativeChatWaveform bars={bars} played={duration > 0 ? time / duration : 0} />
        <input
          type="range"
          // The input is invisible, so the waveform shows its keyboard focus.
          onFocus={(event) => setSeekFocused(event.currentTarget.matches(':focus-visible'))}
          onBlur={() => setSeekFocused(false)}
          aria-label={t('chat.nativeChatMedia.position', 'Position')}
          aria-valuetext={`${formatAudioTime(time)} / ${formatAudioTime(duration)}`}
          min={0}
          max={duration}
          step={duration > 0 ? duration / 100 : 1}
          value={Math.min(time, duration)}
          disabled={duration === 0}
          onChange={(event) => seek(Number(event.currentTarget.value))}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            margin: 0,
            opacity: 0,
            touchAction: 'pan-y'
          }}
        />
      </View>
      <Text style={styles.time}>{formatAudioTime(playing || time > 0 ? time : duration)}</Text>
    </View>
  )
}

export const audioTimelineStylesSheet = themedStyleSheet((colors) => ({
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm
  },
  play: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  waveform: { flex: 1, height: 36 },
  waveformFocused: {
    borderRadius: radii.mark,
    outlineColor: colors.accentBlue,
    outlineStyle: 'solid',
    outlineWidth: 2,
    outlineOffset: 2
  },
  time: {
    minWidth: 36,
    textAlign: 'right',
    color: colors.textSecondary,
    fontSize: type.meta.fontSize,
    fontVariant: ['tabular-nums']
  }
}))

import { useEffect, useRef, useState } from 'react'
import { Camera, PictureInPicture2, X } from 'lucide-react-native'
import { View, Image, Text, ActivityIndicator, Pressable } from 'react-native'
import { MobilePendingButton } from '../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { spacing, radii, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileLiveVoice } from './use-mobile-live-voice'
import type { FrameView } from '../../../../../src/shared/agent-session/live-voice-frame'

function framePhaseText(
  t: ReturnType<typeof useMobileTranslation>,
  phase: FrameView['phase']
): string | null {
  switch (phase) {
    case 'sending':
      return t('chat.liveVoice.frame.sending', 'Sending frame…')
    case 'sent':
      return t('chat.liveVoice.frame.shared', 'Photo sent to Codex')
    case 'stopped':
      return t('chat.liveVoice.frame.stopped', 'Stopped. The image may already have been received.')
    case 'idle':
    case 'failed':
      return null
  }
}

export function useMobileVoiceFrame(voice: MobileLiveVoice | null, keepClear: () => number) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(sheet)
  const colors = useMobileColors()
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const active = useRef(0)
  const liveError = voice?.preview?.error
  const fromLive = useRef(false)
  useEffect(() => {
    if (liveError) {
      fromLive.current = true
      setPreview(liveError)
    }
  }, [liveError])
  const frame = voice?.frame
  const supported = !!frame
  useEffect(() => {
    setPreview('')
    setBusy(false)
    setExpanded(false)
    return () => {
      active.current++
    }
  }, [supported])
  useEffect(() => {
    if (!preview) {
      return
    }
    const timer = setTimeout(() => setPreview(''), 45000)
    return () => clearTimeout(timer)
  }, [preview])
  if (!voice || !frame) {
    return null
  }
  const button = {
    style: styles.button,
    labelStyle: styles.label,
    spinnerColor: colors.textSecondary
  }
  const phase = frame.phase
  const pending = phase === 'sending'
  const shared = phase === 'sent'
  const denied = preview === 'denied'
  const image = preview.startsWith('/9j/') ? preview : frame.image
  const fail = preview === 'timeout' || denied || preview === 'error' || phase === 'failed'
  const discard = () => {
    active.current++
    setBusy(false)
    setPreview('')
    setExpanded(false)
    voice.cancelFrame()
  }
  const discardError = () => {
    fromLive.current = false
    setPreview('')
  }
  const capture = async () => {
    fromLive.current = false
    discard()
    const id = active.current
    setBusy(true)
    try {
      const data = await voice.captureFrame()
      if (id === active.current && data && data !== 'cancel') {
        setPreview(data)
      }
    } catch {
      if (id === active.current) {
        setPreview('error')
      }
    } finally {
      if (id === active.current) {
        setBusy(false)
      }
    }
  }
  const label = t('chat.liveVoice.frame.share', 'Share a frame')
  const failed = t('chat.liveVoice.frame.failed', 'Could not share the frame. Voice is still on.')
  const text =
    preview === 'timeout'
      ? t('chat.liveVoice.frame.timeout', 'Camera closed after 20 seconds.')
      : denied
        ? t('chat.liveVoice.frame.denied', 'Allow camera access for Orca in Settings.')
        : preview === 'error'
          ? t(
              'chat.liveVoice.frame.busy',
              'Could not open the camera. Check that no other app is using it.'
            )
          : fail
            ? failed
            : (framePhaseText(t, phase) ??
              (image ? t('chat.liveVoice.frame.disclosure', 'Sends this photo to Codex.') : null))
  const openLive = () => {
    discardError()
    void voice.openPreview({
      labels: {
        snap: t('chat.liveVoice.frame.snap', 'Snap and Send'),
        flip: t('chat.liveVoice.frame.flip', 'Flip camera'),
        close: t('chat.liveVoice.frame.closePreview', 'Close camera preview'),
        move: t('chat.liveVoice.frame.movePreview', 'Move camera preview')
      },
      describe: (next) =>
        next.phase === 'failed'
          ? failed
          : (framePhaseText(t, next.phase) ??
            t('chat.liveVoice.frame.liveHint', 'Snap sends a photo to Codex')),
      keepClear
    })
  }
  const live = voice.preview
  const liveOpen = !!live?.open
  return {
    camera: (
      <>
        {live ? (
          <MobilePendingButton
            {...button}
            style={[styles.button, liveOpen && styles.selected]}
            label={
              liveOpen
                ? t('chat.liveVoice.frame.closePreview', 'Close camera preview')
                : t('chat.liveVoice.frame.livePreview', 'Live camera')
            }
            iconOnly
            icon={<PictureInPicture2 color={colors.textSecondary} size={16} />}
            onPress={liveOpen ? voice.closePreview : openLive}
            disabled={busy}
          />
        ) : null}
        <MobilePendingButton
          {...button}
          label={label}
          iconOnly
          icon={<Camera color={colors.textSecondary} size={16} />}
          onPress={() => void capture()}
          pending={busy}
          disabled={pending || !!preview || liveOpen}
        />
      </>
    ),
    panel: text ? (
      <View style={styles.panel}>
        {expanded && image && !shared ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chat.liveVoice.frame.collapse', 'Collapse frame')}
            onPress={() => setExpanded(false)}
          >
            <Image
              resizeMode="contain"
              style={styles.large}
              source={{ uri: `data:image/jpeg;base64,${image}` }}
            />
          </Pressable>
        ) : null}
        <View style={styles.row}>
          {image && !expanded ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('chat.liveVoice.frame.alt', 'Captured frame')}
              accessibilityHint={
                shared ? undefined : t('chat.liveVoice.frame.hint', 'Opens the image full size')
              }
              disabled={shared}
              onPress={() => setExpanded(true)}
            >
              <Image
                resizeMode="contain"
                style={shared ? styles.small : styles.thumb}
                source={{ uri: `data:image/jpeg;base64,${image}` }}
              />
            </Pressable>
          ) : null}
          {pending ? <ActivityIndicator color={colors.textSecondary} /> : null}
          <Text accessibilityLiveRegion="polite" style={[styles.text, fail && styles.error]}>
            {text}
            {image && fail ? (
              <Text style={styles.warning}>
                {' '}
                {t('chat.liveVoice.frame.disclosure', 'Sends this photo to Codex.')}
              </Text>
            ) : null}
          </Text>
        </View>
        <View style={styles.actions}>
          {pending ? (
            <MobilePendingButton
              {...button}
              label={t('chat.liveVoice.frame.stop', 'Cancel frame')}
              onPress={discard}
            />
          ) : !shared && !liveOpen && (image || fail) ? (
            <>
              <MobilePendingButton
                {...button}
                label={t('chat.liveVoice.frame.discard', 'Discard frame')}
                iconOnly
                icon={<X size={16} color={colors.textSecondary} />}
                onPress={discard}
              />
              {denied && (
                <MobilePendingButton
                  {...button}
                  label={t('chat.liveVoice.frame.retry', 'Try again')}
                  onPress={() => (fromLive.current ? openLive() : void capture())}
                />
              )}
              {denied ? (
                <MobilePendingButton
                  {...button}
                  label={t('chat.liveVoice.frame.settings', 'Open Settings')}
                  onPress={() => void voice.cameraSettings()}
                />
              ) : (
                <MobilePendingButton
                  {...button}
                  label={t('chat.liveVoice.frame.retake', 'Retake')}
                  onPress={() => void capture()}
                />
              )}
              {image ? (
                <MobilePendingButton
                  {...button}
                  style={[styles.button, styles.primary]}
                  labelStyle={styles.primaryLabel}
                  label={
                    fail
                      ? t('chat.liveVoice.frame.retry', 'Try again')
                      : t('chat.liveVoice.frame.send', 'Send frame')
                  }
                  onPress={() => {
                    void voice.shareFrame(image)
                    setPreview('')
                    setExpanded(false)
                  }}
                />
              ) : null}
            </>
          ) : null}
        </View>
      </View>
    ) : null
  }
}
const sheet = themedStyleSheet((colors) => ({
  warning: { fontWeight: '600', color: colors.chatForegroundStrong },
  panel: { paddingHorizontal: spacing.sm, paddingBottom: spacing.sm, gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  text: { ...type.chatRow, color: colors.chatForegroundStrong, flex: 1 },
  error: { color: colors.statusRed },
  thumb: { width: 58, height: 58, borderRadius: radii.control },
  small: { width: 32, height: 32, borderRadius: radii.control },
  large: { width: '100%', height: 180 },
  selected: { backgroundColor: colors.translucentFill },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap' },
  button: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control,
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row'
  },
  primary: { backgroundColor: colors.surfaceBright },
  primaryLabel: { ...type.buttonCompact, color: colors.bgBase },
  label: { ...type.buttonCompact, color: colors.textSecondary }
}))

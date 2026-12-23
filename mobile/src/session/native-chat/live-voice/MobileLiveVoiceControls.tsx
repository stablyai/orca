import { MobileOpenVoiceChatButton } from './MobileLiveVoiceHost'
import { useMobileVoiceFrame } from './MobileVoiceFrame'
import { hasLiveAudio } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { AudioLines, Volume2, X } from 'lucide-react-native'
import {
  Dimensions,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
  type ViewInstance
} from 'react-native'
import { voiceDraftText } from '../../../../../src/shared/agent-session/live-voice'
import { appendReturnedDraftText } from '../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { MobilePendingButton } from '../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { LiveVoiceState } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import type { MobileLiveVoice } from './use-mobile-live-voice'

function voiceStatus(state: LiveVoiceState, t: ReturnType<typeof useMobileTranslation>): string {
  switch (state) {
    case 'pending':
      return t('chat.liveVoice.connecting', 'Connecting to GPT-Live 1.2…')
    case 'live':
      return t('chat.liveVoice.live', 'Microphone live')
    case 'busy':
      return t('chat.liveVoice.busy', 'The microphone is already in use.')
    case 'unsupported':
      return t('chat.liveVoice.unsupported', 'Update your paired computer to use live voice.')
    case 'microphoneDenied':
      return t('chat.liveVoice.microphoneDenied', 'Allow microphone access for Orca in Settings.')
    case 'wrongModel':
      return t(
        'chat.liveVoice.wrongModel',
        'Voice stopped because the server returned a different model.'
      )
    case 'interrupted':
      return t('chat.liveVoice.interrupted', 'The live voice call was interrupted.')
    case 'disconnected':
      return t('chat.liveVoice.disconnected', 'The live voice call disconnected.')
    case 'audio':
      return t('chat.liveVoice.audioFailed', 'Orca could not start call audio.')
    case 'connect':
      return t(
        'chat.liveVoice.connectFailed',
        'Check the connection to your computer and sign in to Codex there with an eligible ChatGPT plan.'
      )
    case 'idle':
    case 'cancelled':
      return t('chat.liveVoice.ended', 'Live voice ended')
  }
}

export function MobileLiveVoiceControls({
  voice,
  setComposerText
}: {
  voice: MobileLiveVoice | null
  setComposerText: Dispatch<SetStateAction<string>>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const scroll = useRef<ScrollViewInstance>(null)
  const [routeFailed, setRouteFailed] = useState(false)
  const [addedText, setAddedText] = useState<string | null>(null)
  const panel = useRef<ViewInstance>(null)
  const clearance = useRef(0)
  // The floating camera preview stays above this panel so voice controls remain reachable.
  const frame = useMobileVoiceFrame(voice, () => {
    panel.current?.measureInWindow((_x, y) => {
      clearance.current = Dimensions.get('window').height - y
    })
    return clearance.current
  })
  if (!voice) {
    return null
  }
  const startLabel = t('chat.liveVoice.start', 'Start live voice')
  const showPanel =
    (voice.state !== 'idle' && voice.state !== 'cancelled') || voice.transcripts.length > 0
  const begin = () => {
    setRouteFailed(false)
    setAddedText(null)
    voice.start()
  }
  const addLabel = t('chat.liveVoice.addToComposer', 'Add to composer')
  const button = {
    style: styles.button,
    labelStyle: styles.buttonText,
    spinnerColor: colors.textSecondary
  }
  if (!showPanel) {
    return (
      <View style={styles.entry}>
        <MobilePendingButton
          {...button}
          label={startLabel}
          icon={<AudioLines color={colors.textSecondary} size={16} />}
          onPress={begin}
          disabled={!voice.canStart}
        />
      </View>
    )
  }
  return (
    <View ref={panel} style={styles.panel}>
      <View style={styles.rail}>
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {voiceStatus(voice.state, t)}
        </Text>
        {frame?.camera}
        {hasLiveAudio(voice.state) ? (
          <MobilePendingButton
            {...button}
            style={[styles.button, voice.speaker && styles.selected]}
            label={
              voice.speaker
                ? t('chat.liveVoice.speakerOff', 'Turn off iPhone speaker')
                : t('chat.liveVoice.speakerOn', 'Use iPhone speaker')
            }
            icon={<Volume2 color={colors.textSecondary} size={16} />}
            iconOnly
            onPress={() => {
              setRouteFailed(false)
              void voice.toggleSpeaker()?.catch(() => setRouteFailed(true))
            }}
          />
        ) : null}
        {voice.active ? (
          <MobilePendingButton
            {...button}
            label={t('chat.liveVoice.end', 'End')}
            onPress={voice.stop}
          />
        ) : (
          <>
            <MobilePendingButton
              {...button}
              label={t('chat.liveVoice.retry', 'Try again')}
              onPress={begin}
              disabled={!voice.canStart}
            />
            <MobilePendingButton
              {...button}
              label={t('chat.liveVoice.close', 'Close live voice')}
              icon={<X color={colors.textSecondary} size={16} />}
              iconOnly
              onPress={voice.dismiss}
            />
          </>
        )}
      </View>
      {hasLiveAudio(voice.state) && (
        <View style={styles.captionContent}>
          <Text accessibilityLiveRegion="polite" style={styles.caption}>
            {voice.task?.phase === 'attention'
              ? t('chat.liveVoice.attention', 'Codex needs your answer in the voice chat')
              : voice.task
                ? t('chat.liveVoice.working', 'Codex is working…')
                : t(
                    'chat.liveVoice.ask',
                    'Just say what you need. Codex does it in the voice chat, with that chat’s permissions.'
                  )}
          </Text>
          <MobileOpenVoiceChatButton />
          {voice.task && (
            <MobilePendingButton
              {...button}
              label={t('chat.liveVoice.cancelTask', 'Cancel task')}
              onPress={() => voice.cancelTask(voice.task!.id)}
            />
          )}
        </View>
      )}
      {frame?.panel}
      {routeFailed && hasLiveAudio(voice.state) ? (
        <Text accessibilityLiveRegion="polite" style={styles.caption}>
          {t('chat.liveVoice.routeFailed', 'Orca could not change the audio route.')}
        </Text>
      ) : null}
      {voice.transcripts.length > 0 ? (
        <ScrollView
          ref={scroll}
          style={styles.captions}
          contentContainerStyle={styles.captionContent}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        >
          {voice.transcripts.map((turn, index) => {
            const text = voiceDraftText(turn)
            return (
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- captions only append and hold no state.
              <View key={index} style={styles.captionRow}>
                <Text style={styles.author}>
                  {turn.role === 'user'
                    ? t('chat.liveVoice.you', 'You')
                    : t('chat.liveVoice.assistant', 'Assistant')}
                </Text>
                <Text style={styles.caption} selectable>
                  {turn.text}
                </Text>
                {text ? (
                  <MobilePendingButton
                    {...button}
                    label={
                      addedText === text ? t('chat.liveVoice.added', 'Added to composer') : addLabel
                    }
                    onPress={() => {
                      setComposerText((current) =>
                        appendReturnedDraftText(current, text, {
                          preserveConversationCommands: true
                        })
                      )
                      setAddedText(text)
                    }}
                  />
                ) : null}
              </View>
            )
          })}
        </ScrollView>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  entry: { alignItems: 'flex-end', paddingHorizontal: spacing.md },
  panel: {
    backgroundColor: colors.chatPanel,
    borderColor: colors.composerBorder,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.surface,
    marginHorizontal: spacing.md,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.sm
  },
  rail: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  status: {
    ...type.chatAuthor,
    flex: 1,
    color: colors.chatForegroundStrong,
    paddingLeft: spacing.sm
  },
  button: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs
  },
  selected: { backgroundColor: colors.translucentFill },
  buttonText: { ...type.buttonCompact, color: colors.textSecondary },
  captions: { maxHeight: 156 },
  captionContent: { padding: spacing.sm, gap: spacing.sm },
  captionRow: {
    borderTopColor: colors.separator,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.xs
  },
  author: { ...type.chatAuthor, color: colors.textMuted },
  caption: { ...type.chatRow, color: colors.chatForegroundStrong }
}))

import { useContext, useEffect } from 'react'
import { Pressable as RNPressable } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CircleAlert, Laptop, Smartphone } from 'lucide-react-native'
import type { UseMobileDictationResult } from '../hooks/mobile-dictation-session-state'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { Pressable, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import {
  MobileDictationGrapes,
  MobileDictationTimer,
  useMobileDictationElapsed
} from './MobileDictationMeter'
import {
  MobileDictationCancelButton,
  MobileDictationMicIcon,
  MobileDictationRetryButton
} from './MobileDictationLiveControls'
import {
  dictationControlsCopy,
  dictationFailureReason,
  dictationSpokenDuration
} from './mobile-dictation-controls-copy'
import { dictationAwayCopy } from './mobile-dictation-away-copy'
import { composerInputStylesSheet } from '../components/composer-input/composer-input-styles'
import { MotionView } from '../components/motion/css-transition'
import { useFadePresence } from '../components/motion/use-fade-presence'
import { MobileDictationStatusAnnouncement } from './MobileDictationStatusAnnouncement'
import {
  useMobileDictationHost,
  useMobileDictationHostLive,
  MobileDictationPillContext,
  type MobileDictationHostToast
} from './mobile-dictation-host-context'

const TOAST_MS = 4000
// Long enough to read the target's name and reach Open.
const TOAST_WITH_OPEN_MS = 6000

// The meter needs a live recording; finishing and failures show words instead.
function PillStatus({
  dictation,
  elapsedSeconds
}: {
  dictation: UseMobileDictationResult
  elapsedSeconds: number
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  if (dictation.failure) {
    return (
      <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
        {`${dictationFailureReason(dictation.failure, t)} · ${dictationControlsCopy.recordingKept(t)}`}
      </Text>
    )
  }
  if (!dictation.isRecording) {
    return (
      <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
        {dictation.isStarting ? dictationAwayCopy.starting(t) : dictationAwayCopy.finishing(t)}
      </Text>
    )
  }
  return (
    <View className="flex-row items-center gap-1">
      <View className="size-2 rounded-full bg-danger" />
      <Text variant="caption" tone="muted" className="shrink">
        {dictationAwayCopy.listening(t)}
      </Text>
      <Text variant="caption" tone="muted">
        ·
      </Text>
      <MobileDictationTimer elapsedSeconds={elapsedSeconds} />
      {dictation.engine ? (
        <>
          <Text variant="caption" tone="muted">
            ·
          </Text>
          <Icon
            icon={dictation.engine.kind === 'phone' ? Smartphone : Laptop}
            size={16}
            color={colors.mutedForeground}
          />
        </>
      ) : null}
    </View>
  )
}

// The dictation whose target is off screen: tap to go back, ✕ and Stop work from here; a failure stays until Retry or ✕.
function MobileDictationPill({
  title,
  onOpen,
  onStop
}: {
  title: string
  onOpen: () => void
  onStop: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  // Subscribed only while the pill shows, so a hidden pill never re-renders on the dictation's ticks.
  const dictation = useMobileDictationHostLive(useMobileDictationHost())
  const { elapsedSeconds } = useMobileDictationElapsed(dictation.meter)
  const failed = dictation.failure !== null
  return (
    // A floating pill: Paper's popover surface with the menu elevation (and its ring).
    <View className="h-14 flex-row items-center gap-2 rounded-full bg-popover pr-2 pl-4 shadow-menu">
      <Pressable
        className="min-w-0 flex-1 flex-row items-center gap-3 self-stretch"
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={
          failed
            ? `${dictationAwayCopy.stopped(t)}, ${title}`
            : dictationAwayCopy.label(title, dictationSpokenDuration(elapsedSeconds, t), t)
        }
        accessibilityHint={dictationAwayCopy.hint(t)}
      >
        {failed ? (
          <Icon icon={CircleAlert} size={20} color={colors.dangerText} />
        ) : (
          <MobileDictationGrapes meter={dictation.meter} dotSize={4} />
        )}
        <View className="min-w-0 flex-1">
          <Text variant="headline" numberOfLines={1}>
            {failed ? dictationAwayCopy.stopped(t) : title}
          </Text>
          <PillStatus dictation={dictation} elapsedSeconds={elapsedSeconds} />
        </View>
      </Pressable>
      <MobileDictationCancelButton onCancel={() => void dictation.cancel()} discards={failed} />
      {failed ? (
        <MobileDictationRetryButton onRetry={() => void dictation.retry()} labelled />
      ) : (
        <RNPressable
          accessibilityRole="button"
          accessibilityLabel={
            dictation.isProcessing
              ? dictationControlsCopy.finishing(t)
              : dictationControlsCopy.stop(t)
          }
          aria-busy={dictation.isStarting || dictation.isProcessing}
          disabled={dictation.isProcessing}
          style={({ pressed }) => [
            composerInputStyles.controlButton,
            pressed && composerInputStyles.pressed
          ]}
          onPress={onStop}
        >
          <MobileDictationMicIcon
            active={dictation.isStarting || dictation.isRecording}
            processing={dictation.isProcessing}
          />
        </RNPressable>
      )}
    </View>
  )
}

function MobileDictationToast({
  toast,
  onDone,
  bottom
}: {
  toast: MobileDictationHostToast | null
  onDone: () => void
  bottom: number
}) {
  const t = useMobileTranslation()
  useEffect(() => {
    if (!toast) {
      return
    }
    const timer = setTimeout(onDone, toast.open || toast.action ? TOAST_WITH_OPEN_MS : TOAST_MS)
    return () => clearTimeout(timer)
  }, [onDone, toast])
  // The host's announcer reads the message (shell or live region), so the toast itself stays quiet.
  return (
    <View
      className="absolute right-4 left-4 z-[900] items-center"
      style={{ bottom, elevation: 9 }}
      pointerEvents="box-none"
    >
      {toast ? (
        // Paper's Toast: popover, radius-lg, subhead message, brand-text action, menu elevation.
        <View className="min-h-12 max-w-90 flex-row items-center gap-3 rounded-lg bg-popover px-4 py-3 shadow-menu">
          {/* Room for the longest refusal with its computer's name already cut short, so the cut lands in the name. */}
          <Text variant="subhead" numberOfLines={4} className="shrink">
            {toast.message}
          </Text>
          {toast.open || toast.action ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              // The message gives way; the action is never cut.
              className="shrink-0"
              onPress={() => {
                onDone()
                ;(toast.open ?? toast.action?.onPress)?.()
              }}
            >
              <Text variant="subhead" weight="semibold" tone="brand">
                {toast.open ? dictationAwayCopy.open(t) : toast.action?.label}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

// Floats over every screen of the host document, above the bottom inset.
export function MobileDictationPillLayer(): React.JSX.Element | null {
  const insets = useSafeAreaInsets()
  const { stop } = useMobileDictationHost()
  const pill = useContext(MobileDictationPillContext)
  const fade = useFadePresence(pill?.away === true)
  if (!pill) {
    return null
  }
  // Above the home indicator, or above a screen's bottom bar when it reported one.
  const pillBottom = Math.max(insets.bottom + 12, pill.clearance + PILL_GAP)
  return (
    <>
      {fade.mounted ? (
        // Above every screen's own floating controls, below drawers and the host's pending cover (1000).
        <View
          className="absolute right-4 left-4 z-[900]"
          style={{ bottom: pillBottom, elevation: 9 }}
          pointerEvents="box-none"
        >
          <MotionView
            ref={fade.motion.ref}
            style={fade.motion.style}
            pointerEvents={fade.visible ? 'box-none' : 'none'}
          >
            <MobileDictationPill title={pill.title} onOpen={pill.open} onStop={stop} />
          </MotionView>
        </View>
      ) : null}
      <MobileDictationStatusAnnouncement liveText={pill.liveText} />
      <MobileDictationToast
        toast={pill.toast}
        onDone={pill.clearToast}
        bottom={pillBottom + (pill.away ? PILL_HEIGHT + PILL_GAP : 0)}
      />
    </>
  )
}

const PILL_HEIGHT = 56
const PILL_GAP = 8

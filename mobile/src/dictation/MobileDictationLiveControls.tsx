import { useEffect, useMemo, useState, type Ref } from 'react'
import { Pressable, type HostInstance } from 'react-native'
import { CircleAlert, Laptop, Mic, RotateCcw, Smartphone, Square, X } from 'lucide-react-native'
import type { MobileDictationMeter } from '../hooks/mobile-dictation-meter'
import type { MobileDictationEngineShown } from '../hooks/mobile-dictation-session-state'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet
} from '../components/composer-input/composer-input-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { Button } from '../ui/components/Button'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import {
  MobileDictationGrapes,
  MobileDictationTimer,
  useMobileDictationElapsed
} from './MobileDictationMeter'
import { dictationControlsCopy, dictationMeterLabel } from './mobile-dictation-controls-copy'

// The round controls keep the composer's own button look (composer-input-styles); their glyphs
// and words are Paper's.
// A compact cancel in the terminal's status line: Paper's 36 step.
const COMPACT_CANCEL = { width: 36, height: 36 } as const

// Automatic's move from the phone to the computer is named in words this long, then the icon returns.
const MOVED_NOTE_MS = 3000
// A computer finish that lands within this shows no note, so a fast finish never flashes one.
const FINISHING_NOTE_DELAY_MS = 300

// Cancel sits where attach was, far from Stop; a hold released over it cancels too.
export function MobileDictationCancelButton({
  onCancel,
  targetRef,
  compact = false,
  discards = false
}: {
  onCancel: () => void
  targetRef?: Ref<HostInstance>
  compact?: boolean
  // After a failure, ✕ throws the kept recording away.
  discards?: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  return (
    <Pressable
      ref={targetRef}
      accessibilityRole="button"
      accessibilityLabel={
        discards ? dictationControlsCopy.discard(t) : dictationControlsCopy.cancel(t)
      }
      style={({ pressed }) => [
        composerInputStyles.controlButton,
        compact && COMPACT_CANCEL,
        pressed && composerInputStyles.pressed
      ]}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      onPress={onCancel}
    >
      <View pointerEvents="none">
        <Icon icon={X} size={compact ? 16 : 20} color={colors.foreground} />
      </View>
    </Pressable>
  )
}

// The mic's face: a spinner while finishing, a red Stop while live, else the mic. Icons ignore touches, so a swap mid-hold keeps the press.
export function MobileDictationMicIcon({
  active,
  processing
}: {
  active: boolean
  processing: boolean
  // Unused: Paper draws every button glyph at 20 with the 1.5 stroke. Kept for callers outside dictation.
  micSize?: number
  micStroke?: number
}): React.JSX.Element {
  const colors = useUiColors()
  return (
    <View pointerEvents="none">
      {processing ? (
        <Spinner />
      ) : (
        <Icon
          icon={active ? Square : Mic}
          size={20}
          color={active ? colors.dangerText : colors.mutedForeground}
        />
      )}
    </View>
  )
}

// The failure that kept its recording: a reason and "Recording kept", on two lines in chat and one in the terminal.
export function MobileDictationFailureNote({
  reason,
  compact = false
}: {
  reason: string
  compact?: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const kept = dictationControlsCopy.recordingKept(t)
  return (
    <View className={ROW_CLASS} accessible accessibilityLabel={`${reason}. ${kept}.`}>
      <View pointerEvents="none">
        <Icon icon={CircleAlert} size={compact ? 16 : 20} color={colors.dangerText} />
      </View>
      {compact ? (
        <Text variant="caption" numberOfLines={1} className="shrink">
          {`${reason} · ${kept}`}
        </Text>
      ) : (
        <View className="min-w-0 shrink">
          <Text variant="footnote" weight="medium" numberOfLines={1}>
            {reason}
          </Text>
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {kept}
          </Text>
        </View>
      )}
    </View>
  )
}

// Retry sits where Stop was: a labelled pill in chat, the round control in the terminal.
export function MobileDictationRetryButton({
  onRetry,
  labelled
}: {
  onRetry: () => void
  labelled: boolean
}): React.JSX.Element {
  const colors = useUiColors()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  if (labelled) {
    // Paper's compact primary button.
    return (
      <Button
        label={dictationControlsCopy.retryShort(t)}
        accessibilityLabel={dictationControlsCopy.retry(t)}
        icon={RotateCcw}
        size="sm"
        onPress={onRetry}
      />
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={dictationControlsCopy.retry(t)}
      style={({ pressed }) => [
        composerInputStyles.controlButton,
        pressed && composerInputStyles.pressed
      ]}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      onPress={onRetry}
    >
      <View pointerEvents="none">
        <Icon icon={RotateCcw} size={20} color={colors.foreground} />
      </View>
    </Pressable>
  )
}

function EngineIcon({ kind, color }: { kind: MobileDictationEngineShown['kind']; color: string }) {
  return (
    <View pointerEvents="none">
      <Icon icon={kind === 'phone' ? Smartphone : Laptop} size={16} color={color} />
    </View>
  )
}

// Dots, timer and the engine's icon; words only for the few seconds after Automatic moves to the computer.
export function MobileDictationRecordingMeter({
  meter,
  engine,
  computerName,
  dotSize
}: {
  meter: MobileDictationMeter
  engine: MobileDictationEngineShown | null
  computerName: string | null
  dotSize: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { now, elapsedSeconds } = useMobileDictationElapsed(meter)
  const kind = engine?.kind ?? null
  // The clock ticks four times a second; the spoken label changes once.
  const label = useMemo(
    () => dictationMeterLabel(elapsedSeconds, kind, computerName, t),
    [elapsedSeconds, kind, computerName, t]
  )
  if (engine?.movedAt != null && now - engine.movedAt < MOVED_NOTE_MS) {
    return (
      <View className={ROW_CLASS}>
        <EngineIcon kind="computer" color={colors.foreground} />
        <Text variant="footnote" weight="medium" numberOfLines={1} className="shrink">
          {dictationControlsCopy.movedTo(computerName, t)}
        </Text>
      </View>
    )
  }
  return (
    <View className={ROW_CLASS} role="timer" aria-label={label}>
      <View className={ROW_CLASS} importantForAccessibility="no-hide-descendants" aria-hidden>
        <MobileDictationGrapes meter={meter} dotSize={dotSize} />
        <MobileDictationTimer elapsedSeconds={elapsedSeconds} />
        {engine ? <EngineIcon kind={engine.kind} color={colors.mutedForeground} /> : null}
      </View>
    </View>
  )
}

// Says where a slow finish is happening; the phone finishes at once, so it never needs this. Mounted only while finishing.
export function MobileDictationFinishingNote({
  engine,
  computerName
}: {
  engine: MobileDictationEngineShown | null
  computerName: string | null
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const onComputer = engine?.kind === 'computer'
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!onComputer) {
      return
    }
    const timer = setTimeout(() => setSlow(true), FINISHING_NOTE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [onComputer])
  if (!onComputer || !slow) {
    return null
  }
  return (
    <View className={ROW_CLASS}>
      <EngineIcon kind="computer" color={colors.mutedForeground} />
      <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
        {dictationControlsCopy.finishingOn(computerName, t)}
      </Text>
    </View>
  )
}

const ROW_CLASS = 'min-w-0 shrink flex-row items-center gap-2'

// The setup cards' own pieces: how far along a setup is, and its list of steps.
import { Text, View } from 'react-native'
import { AlertCircle, Check, Circle } from 'lucide-react-native'
import { LoadingSpinner } from '../../../../components/feedback/LoadingSpinner'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { cssTransition, MotionView } from '../../../../components/motion/css-transition'
import { EASE_OUT } from '../../../../components/motion/sheet-motion-values'
import { CHAT_CARD_INSET, chatCardLabelType } from '../kit/mobile-native-chat-card-layout'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'

/** `stopped`: it is on this step, but nothing is happening. */
export type MobileBotCardStepState = 'done' | 'current' | 'stopped' | 'failed' | 'todo'

export type MobileBotCardStep = {
  key: string
  label: string
  state: MobileBotCardStepState
  note?: string | null
  /** The step waits on the owner. */
  asks?: boolean
}

/** What the step's mark says. */
function stepStateWord(step: MobileBotCardStep, t: Translate): string {
  if (step.asks) {
    return t('chat.botCards.step.asks', 'Waiting for you')
  }
  switch (step.state) {
    case 'done':
      return t('chat.botCards.step.done', 'Done')
    case 'current':
      return t('chat.botCards.step.current', 'In progress')
    case 'stopped':
      return t('chat.botCards.step.stopped', 'Paused')
    case 'failed':
      return t('chat.botCards.step.failed', 'Failed')
    case 'todo':
      return t('chat.botCards.step.todo', 'Not started')
  }
}

/** One bar per step, filled as far as the setup has come. */
export function MobileBotCardProgress({
  step,
  total
}: {
  step: number
  total: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View aria-hidden importantForAccessibility="no-hide-descendants" style={styles.progress}>
      {Array.from({ length: total }, (_, index) => index).map((index) => (
        <View key={index} style={styles.bar}>
          <MotionView
            style={[
              styles.fill,
              { transform: [{ scaleX: index < step ? 1 : 0 }] },
              cssTransition(['transform'], 320, EASE_OUT)
            ]}
          />
        </View>
      ))}
    </View>
  )
}

/** Every step, and how each stands. */
export function MobileBotCardSteps({
  steps,
  fontScale
}: {
  steps: readonly MobileBotCardStep[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View>
      {steps.map((step) => (
        <View
          key={step.key}
          accessible
          accessibilityLabel={[step.label, stepStateWord(step, t), step.note]
            .filter(Boolean)
            .join(', ')}
          style={styles.step}
        >
          <View style={[styles.mark, { height: chatRowType(fontScale).lineHeight }]}>
            {step.state === 'done' ? (
              <Check size={16} color={colors.textMuted} strokeWidth={2} />
            ) : step.state === 'failed' ? (
              <AlertCircle size={16} color={colors.statusRed} strokeWidth={2} />
            ) : step.state === 'todo' || (step.state === 'stopped' && !step.asks) ? (
              <Circle size={15} color={colors.textMuted} strokeWidth={1.75} />
            ) : step.asks ? (
              <View style={styles.asks} />
            ) : (
              <LoadingSpinner size={14} color={colors.textSecondary} />
            )}
          </View>
          <View style={styles.stepWords}>
            <Text
              style={
                step.state !== 'done' && step.state !== 'todo'
                  ? [styles.current, chatCardLabelType(fontScale)]
                  : [styles.other, chatRowType(fontScale)]
              }
            >
              {step.label}
            </Text>
            {step.note ? (
              <Text style={[styles.other, chatMetaType(fontScale)]}>{step.note}</Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  progress: {
    flexDirection: 'row',
    gap: 3,
    marginTop: spacing.md + spacing.xxs,
    marginBottom: spacing.sm,
    marginHorizontal: CHAT_CARD_INSET
  },
  bar: {
    flex: 1,
    height: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: {
    flex: 1,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary,
    transformOrigin: 'left'
  },
  step: { flexDirection: 'row', gap: spacing.sm, paddingVertical: spacing.xsm },
  mark: { width: 16, alignItems: 'center', justifyContent: 'center' },
  asks: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.agentQuestion
  },
  stepWords: { flex: 1, minWidth: 0, gap: 1 },
  current: { color: colors.textPrimary },
  other: { color: colors.textMuted }
}))

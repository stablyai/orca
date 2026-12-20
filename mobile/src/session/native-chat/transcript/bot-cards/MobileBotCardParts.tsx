// The setup card's body and footer pieces: numbered steps, the inline blocker line, and the footer's one
// filled button, one quiet text action and a ⋯ for the rest.
import { useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CornerDownRight,
  Ellipsis,
  type LucideIcon
} from 'lucide-react-native'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'

export type MobileBotCardStepState = 'done' | 'current' | 'todo'

export type MobileBotCardStep = {
  key: string
  /** Its number, from 1; null draws no mark, as a fold's "+ 2 more steps". */
  n: number | null
  label: string
  state: MobileBotCardStepState
  note?: string | null
  /** The note asks something of the owner. */
  noteAsks?: boolean
  /** Under the step, e.g. a link. */
  extra?: ReactNode
  /** A folded line opens the whole list. */
  onPress?: () => void
}

/** Done: a check on a grey dot, muted. Current: an orange number, bold. To do: an outlined number. */
export function MobileBotCardSteps({
  steps,
  fontScale
}: {
  steps: readonly MobileBotCardStep[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View>
      {steps.map((step) => {
        const body = (
          <>
            <View
              style={[
                styles.mark,
                step.n === null
                  ? null
                  : step.state === 'done'
                    ? styles.markDone
                    : step.state === 'current'
                      ? styles.markCurrent
                      : styles.markTodo
              ]}
            >
              {step.n === null ? null : step.state === 'done' ? (
                <Check size={12} color={colors.textSecondary} strokeWidth={3} />
              ) : (
                <Text style={step.state === 'current' ? styles.numberCurrent : styles.number}>
                  {step.n}
                </Text>
              )}
            </View>
            <View style={styles.stepWords}>
              <Text
                style={[
                  step.state === 'done'
                    ? styles.labelDone
                    : step.state === 'current'
                      ? styles.labelCurrent
                      : styles.labelTodo,
                  scaledType(15, fontScale, 5)
                ]}
              >
                {step.label}
              </Text>
              {step.note ? (
                <Text
                  style={[
                    step.noteAsks ? styles.noteAsks : styles.note,
                    scaledType(13, fontScale, 5)
                  ]}
                >
                  {step.note}
                </Text>
              ) : null}
              {step.extra}
            </View>
          </>
        )
        return step.onPress ? (
          <Pressable
            key={step.key}
            accessibilityRole="button"
            onPress={step.onPress}
            style={({ pressed }) => [styles.step, pressed && pressedStyle]}
          >
            {body}
          </Pressable>
        ) : (
          <View key={step.key} style={styles.step}>
            {body}
          </View>
        )
      })}
    </View>
  )
}

/** Where a setup is stuck, inside the card: a tinted line with an icon and a short sentence. */
export function MobileBotCardBlocker({
  tone,
  text,
  icon,
  fontScale
}: {
  tone: 'red' | 'amber'
  text: string
  icon?: LucideIcon
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const Icon = icon ?? (tone === 'red' ? AlertCircle : AlertTriangle)
  return (
    <View
      accessible
      style={[styles.blocker, tone === 'red' ? styles.blockerRed : styles.blockerAmber]}
    >
      <Icon
        size={15}
        strokeWidth={2}
        color={tone === 'red' ? colors.statusRed : colors.statusAmberText}
        style={styles.blockerIcon}
      />
      <Text style={[styles.blockerText, scaledType(14, fontScale, 5)]}>{text}</Text>
    </View>
  )
}

export type MobileBotCardAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  /** Waits on the host: the filled button shows a spinner. */
  pending?: boolean
  /** Its glyph in the ⋯ sheet. */
  icon?: LucideIcon
  accessibilityLabel?: string
  accessibilityHint?: string
}

type MaybeAction = MobileBotCardAction | null | undefined | false

/** The card's footer: the first action filled, the next one quiet, the rest behind ⋯. `quiet` draws no
 *  filled button, for a card whose only choices are a way out. */
export function MobileBotCardFooter({
  actions,
  quiet = false,
  fontScale
}: {
  actions: readonly MaybeAction[]
  quiet?: boolean
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [moreOpen, setMoreOpen] = useState(false)
  const shown = actions.filter((action): action is MobileBotCardAction => Boolean(action))
  const primary = quiet ? null : (shown[0] ?? null)
  const rest = quiet ? shown : shown.slice(1)
  const secondary = rest[0] ?? null
  const more = rest.slice(1)
  if (!primary && !secondary) {
    return null
  }
  return (
    <View style={styles.footer}>
      {primary ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={primary.accessibilityLabel}
          accessibilityHint={primary.accessibilityHint}
          accessibilityState={{ disabled: primary.disabled === true, busy: primary.pending }}
          disabled={primary.disabled || primary.pending}
          hitSlop={5}
          onPress={primary.onPress}
          style={({ pressed }) => [
            styles.primary,
            primary.disabled && styles.disabled,
            pressed && pressedStyle
          ]}
        >
          {primary.pending ? <ActivityIndicator size="small" color={colors.bgBase} /> : null}
          <Text numberOfLines={1} style={[styles.primaryLabel, scaledType(15, fontScale, 4)]}>
            {primary.label}
          </Text>
        </Pressable>
      ) : null}
      {secondary ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={secondary.accessibilityLabel}
          accessibilityHint={secondary.accessibilityHint}
          accessibilityState={{ disabled: secondary.disabled === true }}
          disabled={secondary.disabled}
          hitSlop={5}
          onPress={secondary.onPress}
          style={({ pressed }) => [
            styles.quiet,
            secondary.disabled && styles.disabled,
            pressed && pressedStyle
          ]}
        >
          <Text numberOfLines={1} style={[styles.quietLabel, scaledType(15, fontScale, 4)]}>
            {secondary.label}
          </Text>
        </Pressable>
      ) : null}
      {more.length > 0 ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chat.botCards.more', 'More choices')}
            hitSlop={5}
            onPress={() => setMoreOpen(true)}
            style={({ pressed }) => [styles.moreButton, pressed && pressedStyle]}
          >
            <Ellipsis size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
          <ActionSheetModal
            visible={moreOpen}
            onClose={() => setMoreOpen(false)}
            actions={more.map((action) => ({
              label: action.label,
              icon: action.icon ?? CornerDownRight,
              disabled: action.disabled === true || action.pending === true,
              ...(action.accessibilityLabel
                ? { accessibilityLabel: action.accessibilityLabel }
                : {}),
              closeBeforePress: true,
              onPress: action.onPress
            }))}
          />
        </>
      ) : null}
    </View>
  )
}

/** A line in the body with a link at its end: "No key? Get one in Composio". */
export function MobileBotCardLinkLine({
  lead,
  link,
  onPress,
  fontScale
}: {
  lead?: string
  link: string
  onPress: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Text style={[styles.linkLine, scaledType(14, fontScale, 5)]}>
      {lead ? `${lead} ` : null}
      <Text accessibilityRole="link" onPress={onPress} style={styles.link}>
        {link}
      </Text>
    </Text>
  )
}

const MARK = 20

const stylesSheet = themedStyleSheet((colors) => ({
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 7 },
  mark: {
    width: MARK,
    height: MARK,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  markDone: { backgroundColor: colors.translucentFill },
  markCurrent: { backgroundColor: colors.agentQuestion },
  markTodo: { borderWidth: 1.5, borderColor: colors.separator },
  number: { fontSize: 11, fontWeight: '600', color: colors.textMuted },
  // Dark ink on the orange in both themes, as the mock's current step.
  numberCurrent: { fontSize: 11, fontWeight: '600', color: '#0a0a0a' },
  stepWords: { flex: 1, minWidth: 0, gap: 1 },
  labelDone: { color: colors.textSecondary },
  labelCurrent: { color: colors.textPrimary, fontWeight: '600' },
  labelTodo: { color: colors.textMuted },
  note: { color: colors.textMuted },
  noteAsks: { color: colors.agentQuestion },
  blocker: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control
  },
  blockerRed: { backgroundColor: colors.statusRedTint },
  blockerAmber: { backgroundColor: colors.statusAmberTint },
  blockerIcon: { marginTop: 2 },
  blockerText: { flex: 1, color: colors.textPrimary },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 14 },
  primary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    flexShrink: 1,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  primaryLabel: { color: colors.bgBase, fontWeight: '600' },
  quiet: { flexShrink: 1, minHeight: 34, justifyContent: 'center' },
  quietLabel: { color: colors.textSecondary, fontWeight: '600' },
  disabled: { opacity: feedback.disabledOpacity },
  moreButton: {
    marginLeft: 'auto',
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center'
  },
  linkLine: { color: colors.textSecondary },
  link: { color: colors.textPrimary, fontWeight: '600' }
}))

import {
  approvalDecisionReason,
  type ApprovalAutoReview
} from '../../../../src/shared/agent-session/requests/prompts/approval-auto-review'
// A Needs you card's answers: a question's as full-width rows that wrap at any length, an approval's as
// Deny beside Allow with the rest under ⋯, as chat's card has them, and what the approval would do above.
import { useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { AlertTriangle, ChevronDown, Ellipsis, Pencil } from 'lucide-react-native'
import { approvalBlockedPathToShow } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import { approvalDetailPreview } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { readShellApprovalDetail } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { nativeChatQuestionOptionLabel } from '../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { NeedsYouAnswer } from './needs-you-held-answers'

/** What a card's answers take: its title, for each one's spoken label, and how an answer is held. */
export type RowAnswers = { title: string; disabled: boolean; answer: NeedsYouAnswer }

export type Choice = {
  key: string
  label: string
  /** What picking it means, in the asker's words. */
  detail?: string
  recommended?: boolean
  onPress: () => void
}

/** `more` sits under ⋯; a choice with no role stacks at full width. */
export type Decision = Choice & { role?: 'primary' | 'decline' | 'more'; destructive?: boolean }

export type InlineApprovalConsent = {
  toolName?: string
  description?: string
  decisionReason?: string
  automaticReview?: ApprovalAutoReview
  blockedPath?: string
  detail?: string
}

export const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

export const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

/** Request-bound approval context drawn directly above its buttons, matching the full card. */
export function NeedsYouApprovalContext({
  consent,
  whole = false
}: {
  consent: InlineApprovalConsent
  /** Starts with all of a long command open, where the card scrolls. */
  whole?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(whole)
  const shell = consent.detail
    ? readShellApprovalDetail(consent.detail, consent.toolName, consent.description)
    : null
  const reasonText = approvalDecisionReason(consent, t)
  const text = shell?.command ?? consent.detail
  const preview = text ? approvalDetailPreview(text) : undefined
  // Allow grants the sandbox opt-out too, so it never waits behind Details.
  const unsandboxed =
    shell?.otherArguments?.startsWith('{"dangerouslyDisableSandbox":true') === true
  const otherArguments = expanded ? shell?.otherArguments : null
  // While otherArguments is collapsed, do not treat it as already displaying blockedPath.
  const neededPath = approvalBlockedPathToShow(
    shell && !otherArguments ? { ...consent, toolName: undefined, detail: preview } : consent
  )
  const hasMore = preview !== text || Boolean(shell?.otherArguments)
  if (!consent.description && !reasonText && !neededPath && !text && !otherArguments) {
    return null
  }
  return (
    <View testID="needs-you-approval-context" style={styles.context}>
      {consent.description ? <Text style={styles.line}>{consent.description}</Text> : null}
      {reasonText ? (
        <Text style={styles.line}>
          <Text style={styles.lineLabel}>{t('chat.permission.reason', 'Reason: ')}</Text>
          {reasonText}
        </Text>
      ) : null}
      {neededPath ? (
        <Text style={styles.line}>
          <Text style={styles.lineLabel}>
            {t('chat.permission.needsAccessTo', 'Needs access to: ')}
          </Text>
          {neededPath}
        </Text>
      ) : null}
      {text ? (
        <Text selectable style={styles.code}>
          {expanded ? text : preview}
        </Text>
      ) : null}
      {unsandboxed ? (
        <View style={styles.warning}>
          <AlertTriangle size={14} color={colors.statusAmberText} strokeWidth={2.2} />
          <Text style={styles.warningText}>
            {t('bots.needs.outsideSandbox', 'Runs outside the sandbox')}
          </Text>
        </View>
      ) : null}
      {otherArguments ? (
        <Text selectable style={styles.otherArguments}>
          {otherArguments}
        </Text>
      ) : null}
      {hasMore ? (
        <NeedsYouDetailsRow expanded={expanded} onToggle={() => setExpanded((open) => !open)} />
      ) : null}
    </View>
  )
}

/** Opens what a card shows the start of, and closes it again. */
export function NeedsYouDetailsRow({
  expanded,
  onToggle
}: {
  expanded: boolean
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onToggle}
      hitSlop={8}
      style={({ pressed }) => [styles.detailsRow, pressed && pressedStyle]}
    >
      <Text style={styles.detailsText}>
        {expanded ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
      </Text>
      {/* Rotate a View around the icon: a style on the icon turns its path out of its own box. */}
      <View style={expanded ? styles.chevronOpen : undefined}>
        <ChevronDown size={14} color={colors.textSecondary} />
      </View>
    </Pressable>
  )
}

/** One tap answers. `onOpen` adds Other… after the choices, or Answer… alone, which opens the ask. */
export function NeedsYouAnswerRows({
  choices,
  onOpen,
  title,
  disabled
}: Omit<RowAnswers, 'answer'> & { choices: readonly Choice[]; onOpen: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // Marks the tap at once, while the card gives way to its line.
  const [picked, setPicked] = useState<string | null>(null)
  const spoken = (action: string) =>
    t('bots.needs.actionFor', '{{action}}: {{title}}', { action, title })
  const other =
    choices.length > 0 ? t('chat.ask.other', 'Other…') : t('bots.needs.answer', 'Answer…')
  return (
    <View style={styles.answers}>
      {choices.map((choice) => {
        const { shown, recommended } = nativeChatQuestionOptionLabel(choice.label)
        return (
          <Pressable
            key={choice.key}
            onPress={() => {
              setPicked(choice.key)
              choice.onPress()
            }}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={[
              spoken(shown),
              choice.recommended || recommended ? t('chat.ask.recommended', 'Recommended') : null,
              choice.detail
            ]
              .filter(Boolean)
              .join(', ')}
            style={({ pressed }) => [styles.answer, pressed && styles.pressed]}
          >
            <View style={[styles.ring, picked === choice.key && styles.ringPicked]}>
              {picked === choice.key ? <View style={styles.dot} /> : null}
            </View>
            <View style={styles.answerText}>
              <View style={styles.labelLine}>
                <Text style={styles.label}>{shown}</Text>
                {choice.recommended || recommended ? (
                  <Text style={styles.recommended}>{t('chat.ask.recommended', 'Recommended')}</Text>
                ) : null}
              </View>
              {choice.detail ? <Text style={styles.line}>{choice.detail}</Text> : null}
            </View>
          </Pressable>
        )
      })}
      <Pressable
        onPress={onOpen}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={spoken(other)}
        style={({ pressed }) => [styles.answer, pressed && styles.pressed]}
      >
        <View style={styles.pencil}>
          <Pencil size={16} color={colors.textSecondary} strokeWidth={2} />
        </View>
        <Text style={[styles.label, styles.otherLabel]}>{other}</Text>
      </Pressable>
    </View>
  )
}

/** An approval's buttons: Deny and Allow share a row when they fit, else every choice stacks. `large`: a
 *  card of its own over a chat, whose buttons also say what a choice means. */
export function NeedsYouDecisionButtons({
  choices,
  title,
  disabled,
  large = false
}: Omit<RowAnswers, 'answer'> & { choices: readonly Decision[]; large?: boolean }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const anchor = useRef<HostInstance>(null)
  // Hidden while off, it must not come back open on its own.
  if (disabled && menuOpen) {
    setMenuOpen(false)
  }
  const more = choices.filter((choice) => choice.role === 'more')
  const declines = choices.filter((choice) => choice.role === 'decline')
  const allows = choices.filter((choice) => choice.role !== 'decline' && choice.role !== 'more')
  const paired = declines.length === 1 && allows.length === 1
  const ordered = paired ? [...declines, ...allows] : [...allows, ...declines]
  // Below a long command they scroll into view well after the card came up.
  const Buttons = large ? ReadFirst : View
  return (
    <Buttons style={styles.actions}>
      <View style={[styles.buttons, !paired && styles.stacked]}>
        {ordered.map((choice) => {
          const primary = choice.role === 'primary'
          return (
            <Pressable
              key={choice.key}
              onPress={choice.onPress}
              hitSlop={BUTTON_HIT_SLOP}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={[
                t('bots.needs.actionFor', '{{action}}: {{title}}', { action: choice.label, title }),
                large && choice.detail
              ]
                .filter(Boolean)
                .join(', ')}
              style={({ pressed }) => [
                styles.button,
                large && styles.largeButton,
                paired && styles.pairedButton,
                primary && styles.primary,
                pressed && pressedStyle
              ]}
            >
              <Text
                style={[
                  styles.buttonText,
                  large && styles.largeButtonText,
                  primary && styles.primaryText
                ]}
              >
                {choice.label}
              </Text>
              {large && choice.detail ? (
                <Text style={[styles.buttonDetail, primary && styles.primaryText]}>
                  {choice.detail}
                </Text>
              ) : null}
            </Pressable>
          )
        })}
      </View>
      {more.length > 0 ? (
        <>
          <View ref={anchor} collapsable={false}>
            <Pressable
              onPress={() => setMenuOpen(true)}
              hitSlop={BUTTON_HIT_SLOP}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`${t('chat.message.moreActions', 'More actions')}: ${title}`}
              accessibilityState={{ expanded: menuOpen, disabled }}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              style={({ pressed }) => [styles.more, pressed && pressedStyle]}
            >
              <Ellipsis size={18} color={colors.textSecondary} strokeWidth={2} />
            </Pressable>
          </View>
          <PullDownMenu
            visible={menuOpen}
            wrapLabels
            anchorRef={anchor}
            align="end"
            groups={[
              more.map((choice) => ({
                id: choice.key,
                label: choice.label,
                destructive: choice.destructive,
                onPress: choice.onPress
              }))
            ]}
            onClose={() => setMenuOpen(false)}
          />
        </>
      ) : null}
    </Buttons>
  )
}

const MARK = 18
const BUTTON_HEIGHT = 36
// Brings a button to the 44 pt touch target; stacked ones meet halfway across their gap.
const BUTTON_SLOP = (44 - BUTTON_HEIGHT) / 2
const BUTTON_HIT_SLOP = { top: BUTTON_SLOP, bottom: BUTTON_SLOP }

const stylesSheet = themedStyleSheet((colors) => ({
  context: { gap: spacing.sm, paddingHorizontal: LIST_ROW_PADDING, paddingBottom: spacing.md },
  line: { ...type.rowSubtitle, color: colors.textSecondary },
  lineLabel: { color: colors.textPrimary, fontWeight: '600' },
  code: { ...type.code, color: colors.textPrimary },
  otherArguments: { ...type.codeDense, color: colors.textMuted },
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  warningText: { ...type.rowSubtitle, flex: 1, color: colors.statusAmberText },
  detailsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    alignSelf: 'flex-start'
  },
  detailsText: { ...type.buttonCompact, color: colors.textSecondary },
  chevronOpen: { transform: [{ rotate: '180deg' }] },
  // The first row's own padding already spaces it from the question.
  answers: { marginTop: -spacing.sm, paddingBottom: spacing.xs },
  answer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: 11
  },
  pressed: { backgroundColor: colors.translucentFill },
  ring: {
    width: MARK,
    height: MARK,
    borderRadius: radii.pill,
    marginTop: (type.chatRow.lineHeight - MARK) / 2,
    borderWidth: 1.5,
    borderColor: colors.choiceBorder,
    alignItems: 'center',
    justifyContent: 'center'
  },
  ringPicked: { borderColor: colors.textPrimary },
  dot: { width: 9, height: 9, borderRadius: radii.pill, backgroundColor: colors.textPrimary },
  pencil: {
    width: MARK,
    height: type.chatRow.lineHeight,
    alignItems: 'center',
    justifyContent: 'center'
  },
  answerText: { flex: 1, minWidth: 0, gap: spacing.xxs },
  labelLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: spacing.sm
  },
  label: { ...type.chatRow, flexShrink: 1, minWidth: 0, color: colors.textPrimary },
  otherLabel: { color: colors.textSecondary },
  recommended: { ...type.rowSubtitle, color: colors.statusGreen },
  actions: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.xs,
    paddingLeft: LIST_ROW_PADDING,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: LIST_ROW_PADDING
  },
  buttons: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  stacked: { flexDirection: 'column', flexWrap: 'nowrap' },
  button: {
    minHeight: BUTTON_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xsm,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  largeButton: { minHeight: 48, paddingHorizontal: spacing.lg },
  largeButtonText: { ...type.button },
  buttonDetail: { ...type.rowSubtitle, textAlign: 'center', color: colors.textSecondary },
  // Equal halves: a long label wraps inside its own button.
  pairedButton: { flexGrow: 1, flexBasis: 112 },
  primary: { backgroundColor: colors.accentBlue },
  buttonText: { ...type.buttonCompact, textAlign: 'center', color: colors.textPrimary },
  primaryText: { color: colors.onAccent },
  more: {
    width: 44,
    height: BUTTON_HEIGHT,
    marginRight: -(44 - 18) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))

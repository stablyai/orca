// A Needs you card's answers: a question's as the buttons it has everywhere it is asked, an approval's as
// Deny beside Allow with the rest under ⋯, as chat's card has them, and what the approval would do above.
import { useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { AlertTriangle, ChevronDown, Ellipsis } from 'lucide-react-native'
import { approvalBlockedPathToShow } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import { approvalDetailPreview } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { readShellApprovalDetail } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  MobileNativeChatAnswerButtons,
  type MobileNativeChatAnswer
} from '../../session/native-chat/transcript/kit/MobileNativeChatAnswerButtons'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { NeedsYouAnswer } from './needs-you-held-answers'

/** What a card's answers take: its title, for each one's spoken label, and how an answer is held. */
export type RowAnswers = { title: string; disabled: boolean; answer: NeedsYouAnswer }

export type Choice = MobileNativeChatAnswer & { key: string }

/** `more` sits under ⋯; a choice with no role stacks at full width. */
export type Decision = Choice & { role?: 'primary' | 'decline' | 'more'; destructive?: boolean }

export type InlineApprovalConsent = {
  toolName?: string
  description?: string
  decisionReason?: string
  blockedPath?: string
  detail?: string
}

export const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

export const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

/** Request-bound approval context drawn directly above its buttons, matching the full card. */
export function NeedsYouApprovalContext({ consent }: { consent: InlineApprovalConsent }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const shell = consent.detail
    ? readShellApprovalDetail(consent.detail, consent.toolName, consent.description)
    : null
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
  if (!consent.description && !consent.decisionReason && !neededPath && !text && !otherArguments) {
    return null
  }
  return (
    <View testID="needs-you-approval-context" style={styles.context}>
      {consent.description ? <Text style={styles.line}>{consent.description}</Text> : null}
      {consent.decisionReason ? (
        <Text style={styles.line}>
          <Text style={styles.lineLabel}>{t('chat.permission.reason', 'Reason: ')}</Text>
          {consent.decisionReason}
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
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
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
      ) : null}
    </View>
  )
}

/** One tap answers. `onOpen` adds Other… after the choices, or Answer… alone, which opens the ask. */
export function NeedsYouAnswerButtons({
  choices,
  onOpen,
  title,
  disabled
}: Omit<RowAnswers, 'answer'> & { choices: readonly Choice[]; onOpen: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <MobileNativeChatAnswerButtons
      answers={choices}
      other={{
        label:
          choices.length > 0 ? t('chat.ask.other', 'Other…') : t('bots.needs.answer', 'Answer…'),
        onPress: onOpen
      }}
      spoken={(action) => t('bots.needs.actionFor', '{{action}}: {{title}}', { action, title })}
      disabled={disabled}
      style={choices.length > 0 ? styles.answers : styles.opens}
    />
  )
}

/** An approval's buttons: Deny and Allow share a row when they fit, else every choice stacks. */
export function NeedsYouDecisionButtons({
  choices,
  title,
  disabled
}: Omit<RowAnswers, 'answer'> & { choices: readonly Decision[] }) {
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
  return (
    <View style={styles.actions}>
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
              accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
                action: choice.label,
                title
              })}
              style={({ pressed }) => [
                styles.button,
                paired && styles.pairedButton,
                primary && styles.primary,
                pressed && pressedStyle
              ]}
            >
              <Text style={[styles.buttonText, primary && styles.primaryText]}>{choice.label}</Text>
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
    </View>
  )
}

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
  // Other… keeps its own room below.
  answers: { paddingHorizontal: LIST_ROW_PADDING, paddingBottom: spacing.xs },
  opens: { paddingHorizontal: LIST_ROW_PADDING, paddingBottom: LIST_ROW_PADDING },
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
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  // Equal halves: a long label wraps inside its own button.
  pairedButton: { flexGrow: 1, flexBasis: 112 },
  primary: { backgroundColor: colors.surfaceBright },
  buttonText: { ...type.buttonCompact, textAlign: 'center', color: colors.textPrimary },
  primaryText: { color: colors.bgBase },
  more: {
    width: 44,
    height: BUTTON_HEIGHT,
    marginRight: -(44 - 18) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))

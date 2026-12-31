import { memo, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  View,
  type HostInstance,
  type LayoutChangeEvent
} from 'react-native'
import { Ellipsis } from 'lucide-react-native'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobilePendingControl } from '../../../../components/controls/use-mobile-pending-control'
import { MobileEdgeFadeScrollView } from '../../../../components/list/MobileEdgeFadeScrollView'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { useReadBeforePress } from '../../../../components/bottom-drawer/second-tap-guard'
import { PullDownMenu } from '../../../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { feedback, pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject,
  URL_APPROVAL_DECLINE_OPTION_ID,
  URL_APPROVAL_OPEN_OPTION_ID
} from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import {
  isApprovalStopOption,
  splitTwoButtonApproval,
  type MobileChatPermission,
  type PermissionOption
} from './mobile-native-chat-permission'
import { canOpenUrlRequestPage, openUrlRequestPage } from './MobileNativeChatUrlRequest'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'
import { mobileNativeChatAskStylesSheet } from './MobileNativeChatAsk.styles'
import { MobileNativeChatPermissionContext } from './MobileNativeChatPermissionContext'
import { useMobileNativeChatPermissionDeclineWords } from './MobileNativeChatPermissionDeclineWords'
import {
  MobileNativeChatPromptCardNotNow,
  MobileNativeChatPromptCardTitle
} from './MobileNativeChatPromptCardTitle'

// Option sends are keyed by their payload; the cancel action by a key no payload can take.
const CANCEL = '\0cancel'
const CARD_PADDING = spacing.lg
const BUTTON_MIN_HEIGHT = 48
const MIN_TOUCH_TARGET = 44
const MORE_ICON_SIZE = 18

/** Every approval on the phone: single-edge alignment, command before reason, and Deny/Allow side by side. */
function MobileNativeChatPermissionImpl({
  permission,
  onRespond,
  onCancel,
  onCollapse,
  hideCollapseFooter = false,
  preserveTitle = false,
  onAnswerInTerminal,
  note,
  onOpenWorker,
  notice
}: {
  permission: MobileChatPermission
  onRespond: (send: string, words?: string) => Promise<boolean>
  onAnswerInTerminal?: () => void
  onCancel?: (prompt?: NonNullable<MobileChatPermission['prompt']>) => Promise<boolean>
  onCollapse?: () => void
  hideCollapseFooter?: boolean
  preserveTitle?: boolean
  note?: ReactNode
  onOpenWorker?: () => void
  notice?: string | null
}): React.JSX.Element {
  const askStyles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // An accepted answer keeps the card locked until the host retires it (the card remounts).
  const { pending, run } = useMobilePendingControl<string>({ holdAccepted: true })
  const submitting = pending !== null
  const wasRead = useReadBeforePress()
  const answersFloor = useAnswersHalfCardFloor()
  const [menuOpen, setMenuOpen] = useState(false)
  const moreAnchorRef = useRef<HostInstance | null>(null)
  const newerSubject = isNewerApprovalSubject(permission.subject)
  const url = isUrlApprovalSubject(permission.subject) ? permission.subject.url : null
  const isShell =
    !preserveTitle &&
    url === null &&
    !isPlanApprovalSubject(permission.subject) &&
    !newerSubject &&
    ((permission.toolName !== undefined && isCommandToolName(permission.toolName)) ||
      permission.title === 'Run a command?')
  const title =
    url !== null
      ? t('chat.urlRequest.title', 'Sign-in requested')
      : isShell
        ? t('chat.permission.runCommandTitle', 'Run this command?')
        : permission.title
  const optionLabel = (option: PermissionOption): string =>
    url === null
      ? option.label
      : structuredApprovalOptionId(option.send) === URL_APPROVAL_OPEN_OPTION_ID
        ? t('chat.urlRequest.open', 'Open sign-in page')
        : structuredApprovalOptionId(option.send) === URL_APPROVAL_DECLINE_OPTION_ID
          ? t('chat.urlRequest.decline', 'Decline')
          : option.label
  // The next request's card comes up where this one's Allow was.
  const answer: typeof run = async (control, send) => wasRead() && run(control, send)
  const respond = (option: PermissionOption, opensUrl: boolean) =>
    void answer(option.send, () => {
      if (opensUrl) {
        openUrlRequestPage(url!)
      }
      return onRespond(option.send)
    })
  const cancel = onCancel && (() => void answer(CANCEL, () => onCancel(permission.prompt)))
  const decline = useMobileNativeChatPermissionDeclineWords(permission, pending, run, onRespond)
  const footerFold = hideCollapseFooter ? undefined : onCollapse
  const twoButton = splitTwoButtonApproval(permission)
  const stackedStop =
    twoButton || newerSubject ? undefined : permission.options.find(isApprovalStopOption)
  const stackedOptions = stackedStop
    ? permission.options.filter((option) => option !== stackedStop)
    : permission.options
  const stopOption = twoButton?.stopOption ?? stackedStop
  const menuActions: ActionSheetAction[] = []
  if (twoButton) {
    menuActions.push({
      id: 'allowForSession',
      label:
        twoButton.session.label === 'Allow for this session'
          ? t('chat.permission.allowForSession', 'Allow for session')
          : twoButton.session.label,
      disabled: submitting || newerSubject,
      onPress: () => respond(twoButton.session, false)
    })
  }
  if (stopOption) {
    menuActions.push({
      id: 'denyAndStop',
      label: t('chat.permission.denyAndStop', 'Deny and stop'),
      destructive: true,
      disabled: submitting || newerSubject,
      onPress: () => respond(stopOption, false)
    })
  } else if (cancel && !footerFold) {
    if (!permission.cancelDismissesOnly) {
      menuActions.push({
        id: 'denyAndStop',
        label: t('chat.permission.denyAndStop', 'Deny and stop'),
        destructive: true,
        disabled: submitting,
        onPress: cancel
      })
    } else if (!twoButton || newerSubject) {
      // Non-two-button dismiss-only cards (e.g. Claude plans) and newer-host cards whose
      // buttons are disabled need a distinct dismissal path without claiming to stop the turn.
      menuActions.push({
        id: 'dismiss',
        label: t('chat.sendError.dismiss', 'Dismiss'),
        disabled: submitting,
        onPress: cancel
      })
    }
  }
  const hasMenu = !decline.typed && menuActions.length > 0
  const menuVisible = menuOpen && hasMenu && !submitting
  const menuPending =
    pending === CANCEL ||
    (twoButton !== null && pending === twoButton.session.send) ||
    (stopOption !== undefined && pending === stopOption.send)
  const showFold = !decline.typed && Boolean(onCollapse)
  const showFooterAction = !decline.typed && Boolean(footerFold)
  const showFooter = showFooterAction || Boolean(notice)
  const moreButton = hasMenu ? (
    <View ref={moreAnchorRef} collapsable={false}>
      <Pressable
        testID="approval-card-more"
        accessibilityRole="button"
        accessibilityLabel={t('chat.message.moreActions', 'More actions')}
        accessibilityState={{ expanded: menuVisible, disabled: submitting }}
        aria-expanded={menuVisible}
        aria-haspopup="menu"
        disabled={submitting}
        onPress={() => setMenuOpen((open) => !open)}
        style={({ pressed }) => [
          styles.moreButton,
          !showFold && styles.moreButtonFlushEnd,
          submitting && { opacity: feedback.disabledOpacity },
          pressed && pressedStyle
        ]}
      >
        {menuPending ? (
          <ActivityIndicator size="small" color={colors.textMuted} />
        ) : (
          <Ellipsis size={MORE_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
        )}
      </Pressable>
    </View>
  ) : null

  const renderChoice = (
    option: PermissionOption,
    { primary, opensUrl, split }: { primary: boolean; opensUrl: boolean; split?: boolean }
  ) => (
    <MobilePendingButton
      key={`${option.send}:${option.label}`}
      label={optionLabel(option)}
      accessibilityHint={option.hint}
      style={[
        askStyles.row,
        styles.option,
        split && styles.twoButton,
        primary && styles.optionPrimary
      ]}
      contentStyle={askStyles.rowBody}
      spinnerColor={
        primary
          ? colors.onAccent
          : option.declines
            ? colors.answerCardDestructiveText
            : colors.textPrimary
      }
      pending={pending === option.send}
      disabled={submitting || newerSubject || (opensUrl && !canOpenUrlRequestPage(url!))}
      onPress={() => respond(option, opensUrl)}
    >
      <Text
        numberOfLines={split ? 3 : undefined}
        style={[
          askStyles.rowTitle,
          styles.optionTitle,
          primary && styles.optionTitlePrimary,
          option.declines && styles.optionTitleDestructive
        ]}
      >
        {optionLabel(option)}
      </Text>
      {/* A phone can't hover, so what an option saves (Always allow) shows under its label. */}
      {option.hint ? <Text style={styles.optionHint}>{option.hint}</Text> : null}
    </MobilePendingButton>
  )

  return (
    <View
      testID="native-chat-approval-card"
      style={[askStyles.card, styles.card]}
      onLayout={twoButton ? undefined : answersFloor.onCardLayout}
    >
      <MobileEdgeFadeScrollView
        fadeColor={colors.answerCardSurface}
        contentContainerStyle={styles.scrollContent}
      >
        <MobileNativeChatPromptCardTitle
          flush
          trailing={moreButton}
          onFold={decline.typed ? undefined : onCollapse}
          foldDisabled={submitting}
        >
          <Text style={askStyles.title}>{title}</Text>
        </MobileNativeChatPromptCardTitle>
        <MobileNativeChatPermissionContext
          permission={permission}
          newerSubject={newerSubject}
          onOpenWorker={onOpenWorker}
          note={note}
        />
      </MobileEdgeFadeScrollView>
      {twoButton ? (
        <View testID="native-chat-approval-actions" style={styles.answers}>
          {decline.hint}
          {!decline.typed ? (
            <ReadFirst style={styles.twoButtonRow}>
              {renderChoice(twoButton.deny, { primary: false, opensUrl: false, split: true })}
              {renderChoice(twoButton.allow, { primary: true, opensUrl: false, split: true })}
            </ReadFirst>
          ) : null}
        </View>
      ) : (
        <ScrollView
          testID="native-chat-approval-actions"
          style={[styles.answersScroll, answersFloor.answersStyle]}
          contentContainerStyle={styles.answers}
          onContentSizeChange={answersFloor.onAnswersSize}
          nestedScrollEnabled
        >
          {decline.hint}
          {!decline.typed &&
          (stackedOptions.length > 0 || (permission.options.length === 0 && onAnswerInTerminal)) ? (
            <View style={styles.options}>
              {/* Each its own: one can still lie below what the card shows. */}
              {stackedOptions.map((option, index) => (
                <ReadFirst key={`${option.send}:${option.label}`}>
                  {renderChoice(option, {
                    opensUrl:
                      url !== null &&
                      structuredApprovalOptionId(option.send) === URL_APPROVAL_OPEN_OPTION_ID,
                    primary: index === 0 && !permission.neutralOptions && !option.declines
                  })}
                </ReadFirst>
              ))}
              {permission.options.length === 0 && onAnswerInTerminal ? (
                <Pressable
                  key="terminal"
                  accessibilityRole="button"
                  style={({ pressed }) => [askStyles.row, styles.option, pressed && pressedStyle]}
                  onPress={onAnswerInTerminal}
                >
                  <Text style={[askStyles.rowTitle, styles.optionTitle]}>
                    {t('chat.promptCard.answerInTerminal', 'Answer in terminal')}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      )}
      {showFooter ? (
        <View
          style={[askStyles.footer, styles.footer, decline.line ? styles.footerAboveReply : null]}
        >
          {showFooterAction ? (
            <MobileNativeChatPromptCardNotNow
              onFold={footerFold}
              pending={false}
              disabled={submitting}
            />
          ) : null}
          {notice ? (
            <Text style={askStyles.notice} accessibilityRole="alert">
              {notice}
            </Text>
          ) : null}
        </View>
      ) : decline.line ? null : (
        <View style={styles.bottomPad} />
      )}
      {decline.line}
      {hasMenu ? (
        <PullDownMenu
          visible={menuVisible}
          anchorRef={moreAnchorRef}
          align="end"
          groups={[menuActions]}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </View>
  )
}

export const MobileNativeChatPermission = memo(MobileNativeChatPermissionImpl)

function useAnswersHalfCardFloor() {
  const [cardHeight, setCardHeight] = useState(0)
  const [answersHeight, setAnswersHeight] = useState(0)
  return {
    answersStyle: { minHeight: Math.min(answersHeight, cardHeight / 2) },
    onCardLayout: (event: LayoutChangeEvent) => setCardHeight(event.nativeEvent.layout.height),
    onAnswersSize: (_width: number, height: number) => setAnswersHeight(height)
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    backgroundColor: colors.answerCardSurface,
    borderWidth: 1,
    borderColor: colors.answerCardBorder
  },
  scrollContent: { gap: spacing.sm, paddingHorizontal: CARD_PADDING, paddingTop: CARD_PADDING },
  moreButton: {
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: (type.rowTitle.lineHeight - MIN_TOUCH_TARGET) / 2
  },
  moreButtonFlushEnd: { marginEnd: -(MIN_TOUCH_TARGET - MORE_ICON_SIZE) / 2 },
  answersScroll: { flexGrow: 0, flexShrink: 1 },
  answers: { paddingHorizontal: CARD_PADDING },
  twoButtonRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  twoButton: { flex: 1, minWidth: 0 },
  options: { marginTop: spacing.sm, gap: spacing.sm },
  option: {
    minHeight: BUTTON_MIN_HEIGHT,
    // A capsule on one line, and still round once a long label wraps.
    borderRadius: radii.group,
    backgroundColor: colors.answerCardRow
  },
  optionPrimary: { backgroundColor: colors.accentBlue },
  optionTitle: { textAlign: 'center' },
  optionTitlePrimary: { color: colors.onAccent, fontWeight: '600' },
  optionTitleDestructive: { color: colors.answerCardDestructiveText },
  optionHint: { ...type.rowSubtitle, color: colors.textSecondary, textAlign: 'center' },
  footer: {
    marginTop: spacing.sm,
    paddingLeft: CARD_PADDING,
    paddingRight: CARD_PADDING,
    paddingBottom: CARD_PADDING
  },
  footerAboveReply: { paddingBottom: 0 },
  bottomPad: { height: CARD_PADDING }
}))

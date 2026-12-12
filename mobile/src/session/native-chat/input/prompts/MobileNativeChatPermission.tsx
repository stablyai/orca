import { memo, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, Text, View, type LayoutChangeEvent } from 'react-native'
import { ChevronDown, ShieldQuestion } from 'lucide-react-native'
import { approvalDetailPreview } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { approvalBlockedPathToShow } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import { readShellApprovalDetail } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobilePendingControl } from '../../../../components/controls/use-mobile-pending-control'
import { MobileNativeChatMarkdown } from '../../transcript/message-content/MobileNativeChatMarkdown'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject,
  URL_APPROVAL_DECLINE_OPTION_ID,
  URL_APPROVAL_OPEN_OPTION_ID
} from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import { permissionSendLock, type MobileChatPermission } from './mobile-native-chat-permission'
import {
  canOpenUrlRequestPage,
  MobileNativeChatUrlTarget,
  openUrlRequestPage
} from './MobileNativeChatUrlRequest'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'
import {
  ASK_CARD_PADDING,
  mobileNativeChatAskStylesSheet,
  PROMPT_CARD_TEXT_INSET,
  TITLE_GLYPH_SIZE
} from './MobileNativeChatAsk.styles'
import { useMobileNativeChatPermissionDeclineWords } from './MobileNativeChatPermissionDeclineWords'
import {
  MobileNativeChatPromptCardNotNow,
  MobileNativeChatPromptCardTitle
} from './MobileNativeChatPromptCardTitle'

// Option sends are keyed by their payload; the footer's cancel by a key no payload can take.
const CANCEL = '\0cancel'

/** Every approval on the phone (the agent's own, a worker's, a paired server's): the ask card's
 *  anatomy, the request in an inset code box, and the answers as filled rows apart. */
function MobileNativeChatPermissionImpl({
  permission,
  onRespond,
  onCancel,
  onCollapse,
  hideCollapseFooter = false,
  onAnswerInTerminal,
  note,
  onOpenWorker,
  notice
}: {
  permission: MobileChatPermission
  onRespond: (send: string, words?: string) => Promise<boolean>
  /** Shown when the card has no options: only the terminal can answer it. */
  onAnswerInTerminal?: () => void
  onCancel?: (prompt?: NonNullable<MobileChatPermission['prompt']>) => Promise<boolean>
  // Collapse writes nothing to the agent.
  onCollapse?: () => void
  /** Omit the footer's "Not now" fold link when the choices already include one; the header chevron still folds. */
  hideCollapseFooter?: boolean
  /** Under the request: what the card's owner adds, e.g. a worker prompt's countdown. */
  note?: ReactNode
  /** Opens the worker that asked, from the card's details. */
  onOpenWorker?: () => void
  /** Why the last answer didn't go. */
  notice?: string | null
}): React.JSX.Element {
  const askStyles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // An accepted answer keeps the card locked until the host retires it (the card remounts).
  const { pending, run } = useMobilePendingControl<string>(permissionSendLock(permission))
  const submitting = pending !== null
  const answersFloor = useAnswersHalfCardFloor()
  // Unknown newer-host subjects allow only cancellation; preserve their detail for the reader.
  const newerSubject = isNewerApprovalSubject(permission.subject)
  // A page to open: its option opens it, and the back-out stays quiet.
  const url = isUrlApprovalSubject(permission.subject) ? permission.subject.url : null
  const title = url === null ? permission.title : t('chat.urlRequest.title', 'Sign-in requested')
  const optionLabel = (option: MobileChatPermission['options'][number]): string =>
    url === null
      ? option.label
      : structuredApprovalOptionId(option.send) === URL_APPROVAL_OPEN_OPTION_ID
        ? t('chat.urlRequest.open', 'Open sign-in page')
        : structuredApprovalOptionId(option.send) === URL_APPROVAL_DECLINE_OPTION_ID
          ? t('chat.urlRequest.decline', 'Decline')
          : option.label
  const respond = (option: MobileChatPermission['options'][number], opensUrl: boolean) =>
    void run(option.send, () => {
      // Opened only by the press the send admits, still inside the tap.
      if (opensUrl) {
        openUrlRequestPage(url!)
      }
      return onRespond(option.send)
    })
  const cancel = onCancel && (() => void run(CANCEL, () => onCancel(permission.prompt)))
  const decline = useMobileNativeChatPermissionDeclineWords(permission, pending, run, onRespond)
  const footerFold = hideCollapseFooter ? undefined : onCollapse
  const showFooterAction = !decline.typed && Boolean(footerFold || cancel)
  return (
    <View
      testID="native-chat-approval-card"
      style={[askStyles.card, styles.card]}
      onLayout={answersFloor.onCardLayout}
    >
      <ScrollView style={askStyles.scroll} nestedScrollEnabled>
        <MobileNativeChatPromptCardTitle
          icon={
            <ShieldQuestion size={TITLE_GLYPH_SIZE} color={colors.textPrimary} strokeWidth={2} />
          }
          onFold={decline.typed ? undefined : onCollapse}
          foldDisabled={submitting}
        >
          {/* Plain text: a tool or server name is never markup. */}
          <Text style={askStyles.title}>{title}</Text>
        </MobileNativeChatPromptCardTitle>
        <MobileNativeChatPermissionContext
          permission={permission}
          newerSubject={newerSubject}
          onOpenWorker={onOpenWorker}
          note={note}
        />
      </ScrollView>
      {/* Its own scroll, so a request with many choices still reaches the last. */}
      <ScrollView
        testID="native-chat-approval-actions"
        style={[styles.answersScroll, answersFloor.answersStyle]}
        contentContainerStyle={styles.answers}
        onContentSizeChange={answersFloor.onAnswersSize}
        nestedScrollEnabled
      >
        {decline.hint}
        {!decline.typed && (permission.options.length > 0 || onAnswerInTerminal) ? (
          <View style={styles.options}>
            {permission.options.map((option, index) => {
              const opensUrl =
                url !== null &&
                structuredApprovalOptionId(option.send) === URL_APPROVAL_OPEN_OPTION_ID
              // The first choice is the filled primary unless the agent shows its choices as equals.
              const primary = index === 0 && !permission.neutralOptions && !option.declines
              return (
                <MobilePendingButton
                  key={`${option.send}:${option.label}`}
                  label={optionLabel(option)}
                  style={[askStyles.row, styles.option, primary && styles.optionPrimary]}
                  contentStyle={askStyles.rowBody}
                  spinnerColor={primary ? colors.bgBase : colors.textPrimary}
                  pending={pending === option.send}
                  disabled={submitting || newerSubject || (opensUrl && !canOpenUrlRequestPage(url))}
                  onPress={() => respond(option, opensUrl)}
                >
                  <Text
                    style={[
                      askStyles.rowTitle,
                      styles.optionTitle,
                      primary && styles.optionTitlePrimary,
                      option.declines && styles.optionTitleDestructive
                    ]}
                  >
                    {optionLabel(option)}
                  </Text>
                </MobilePendingButton>
              )
            })}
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
      {showFooterAction || notice ? (
        <View style={[askStyles.footer, styles.footer]}>
          {showFooterAction ? (
            <MobileNativeChatPromptCardNotNow
              // Folding writes nothing; a card that can't fold offers its cancel, which stops the turn.
              onFold={footerFold}
              onCancel={cancel}
              cancelStops
              pending={pending === CANCEL}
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
    </View>
  )
}

export const MobileNativeChatPermission = memo(MobileNativeChatPermissionImpl)

/** Flex shrinks both scrolls in proportion, so a long plan would squeeze the answers; they keep
 *  half the card, or all of themselves if shorter. */
function useAnswersHalfCardFloor() {
  const [cardHeight, setCardHeight] = useState(0)
  const [answersHeight, setAnswersHeight] = useState(0)
  return {
    answersStyle: { minHeight: Math.min(answersHeight, cardHeight / 2) },
    onCardLayout: (event: LayoutChangeEvent) => setCardHeight(event.nativeEvent.layout.height),
    onAnswersSize: (_width: number, height: number) => setAnswersHeight(height)
  }
}

function MobileNativeChatPermissionContext({
  permission,
  newerSubject,
  onOpenWorker,
  note
}: {
  permission: MobileChatPermission
  newerSubject: boolean
  onOpenWorker?: () => void
  note?: ReactNode
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const neededPath = approvalBlockedPathToShow(permission)
  if (
    !permission.description &&
    !permission.decisionReason &&
    !neededPath &&
    !permission.subject &&
    !permission.detail &&
    !onOpenWorker &&
    !note
  ) {
    return null
  }
  return (
    <View testID="native-chat-approval-content" style={styles.content}>
      {permission.description ? <Text style={styles.line}>{permission.description}</Text> : null}
      {permission.decisionReason ? (
        <Text style={styles.line}>
          <Text style={styles.lineLabel}>{t('chat.permission.reason', 'Reason: ')}</Text>
          {permission.decisionReason}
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
      {isPlanApprovalSubject(permission.subject) ? (
        <View style={styles.plan}>
          <MobileNativeChatMarkdown content={permission.subject.text} />
          {permission.subject.filePath ? (
            <Text style={styles.planFile}>
              {t('chat.permission.planFile', 'Plan file: {{filePath}}', {
                filePath: permission.subject.filePath
              })}
            </Text>
          ) : null}
        </View>
      ) : isUrlApprovalSubject(permission.subject) ? (
        <MobileNativeChatUrlTarget url={permission.subject.url} />
      ) : permission.detail || onOpenWorker ? (
        <MobileNativeChatPermissionDetail
          detail={permission.detail}
          toolName={permission.toolName}
          description={permission.description}
          onOpenWorker={onOpenWorker}
          note={note}
        />
      ) : note ? (
        <View style={styles.note}>{note}</View>
      ) : null}
      {newerSubject ? (
        <Text testID="native-chat-approval-needs-newer-orca" style={styles.line}>
          {t('chat.permission.newerVersionRequired', 'This request needs a newer version of Orca.')}
        </Text>
      ) : null}
    </View>
  )
}

/** The request as the chat shows code; the rest of its input and the worker link wait behind Details. */
function MobileNativeChatPermissionDetail({
  detail,
  toolName,
  description,
  onOpenWorker,
  note
}: {
  detail: string | undefined
  toolName: string | undefined
  description: string | undefined
  onOpenWorker?: () => void
  note?: ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const shell = detail ? readShellApprovalDetail(detail, toolName, description) : null
  const text = shell?.command ?? detail
  const preview = text ? approvalDetailPreview(text) : undefined
  // Allow grants the sandbox opt-out too, so it never waits behind Details (the reader writes it first).
  const unsandboxed =
    shell?.otherArguments?.startsWith('{"dangerouslyDisableSandbox":true') === true
  const otherArguments = expanded || unsandboxed ? shell?.otherArguments : null
  const hasMore =
    preview !== text || (Boolean(shell?.otherArguments) && !unsandboxed) || Boolean(onOpenWorker)
  return (
    <>
      {text ? (
        <View style={styles.codeBox}>
          <Text selectable style={styles.code}>
            {expanded ? text : preview}
          </Text>
        </View>
      ) : null}
      {otherArguments ? (
        <Text selectable style={styles.otherArguments}>
          {otherArguments}
        </Text>
      ) : null}
      {note ? <View style={styles.note}>{note}</View> : null}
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
          <ChevronDown
            size={14}
            color={colors.textSecondary}
            style={expanded ? styles.chevronOpen : undefined}
          />
        </Pressable>
      ) : null}
      {expanded && onOpenWorker ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenWorker}
          hitSlop={8}
          style={({ pressed }) => [styles.detailsRow, pressed && pressedStyle]}
        >
          <Text style={styles.openWorker}>
            {t('chat.workerApproval.openWorker', 'Open worker')}
          </Text>
        </Pressable>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // A full edge and its own surface, so the card reads apart from the chat behind it.
  card: {
    backgroundColor: colors.answerCardSurface,
    borderWidth: 1,
    borderColor: colors.answerCardBorder
  },
  content: { gap: spacing.xsm, marginTop: spacing.xxs },
  // Words sit on the title's text edge; the command and a plan take the card's width.
  line: {
    ...type.rowSubtitle,
    color: colors.answerCardTextSecondary,
    paddingLeft: PROMPT_CARD_TEXT_INSET,
    paddingRight: LIST_ROW_PADDING
  },
  lineLabel: { color: colors.textPrimary, fontWeight: '600' },
  plan: { paddingHorizontal: LIST_ROW_PADDING },
  note: { paddingLeft: PROMPT_CARD_TEXT_INSET, paddingRight: LIST_ROW_PADDING },
  codeBox: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.answerCardInset
  },
  code: { ...type.codeDense, color: colors.textPrimary },
  otherArguments: { ...type.codeDense, color: colors.textMuted },
  planFile: {
    ...type.codeDense,
    marginTop: spacing.sm,
    color: colors.textSecondary
  },
  detailsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    alignSelf: 'flex-start',
    marginLeft: PROMPT_CARD_TEXT_INSET
  },
  detailsText: { ...type.buttonCompact, color: colors.textSecondary },
  chevronOpen: { transform: [{ rotate: '180deg' }] },
  openWorker: { ...type.buttonCompact, color: colors.textPrimary },
  answersScroll: { flexGrow: 0, flexShrink: 1 },
  answers: { paddingHorizontal: ASK_CARD_PADDING },
  // Separate filled rows: gaps, not hairlines, keep the choices apart.
  options: { marginTop: spacing.sm, gap: spacing.xsm },
  option: { borderRadius: radii.control, backgroundColor: colors.answerCardRow },
  optionPrimary: { backgroundColor: colors.surfaceBright },
  optionTitle: { textAlign: 'center' },
  optionTitlePrimary: { color: colors.bgBase, fontWeight: '600' },
  optionTitleDestructive: { color: colors.answerCardDestructiveText },
  // The bar's own gap above the rows' group is the answers' scroll edge.
  footer: { marginTop: spacing.sm },
  bottomPad: { height: ASK_CARD_PADDING }
}))

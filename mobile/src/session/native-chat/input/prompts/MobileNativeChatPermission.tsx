import { memo, useState, type ReactNode } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { ChevronDown, ShieldQuestion } from 'lucide-react-native'
import { approvalDetailPreview } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { approvalBlockedPathToShow } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import { readShellApprovalDetail } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { useMobilePendingControl } from '../../../../components/controls/use-mobile-pending-control'
import { MobileNativeChatMarkdown } from '../../transcript/message-content/MobileNativeChatMarkdown'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, Pressable, ScrollView, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject,
  URL_APPROVAL_DECLINE_OPTION_ID,
  URL_APPROVAL_OPEN_OPTION_ID
} from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import {
  canOpenUrlRequestPage,
  MobileNativeChatUrlTarget,
  openUrlRequestPage
} from './MobileNativeChatUrlRequest'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'
import { ASK_CLASS, TITLE_GLYPH_SIZE } from './MobileNativeChatAsk.styles'
import {
  MobileNativeChatPromptCardGroup,
  MobileNativeChatPromptChoiceRow
} from './MobileNativeChatPromptCardGroup'
import { useMobileNativeChatPermissionDeclineWords } from './MobileNativeChatPermissionDeclineWords'
import {
  MobileNativeChatPromptCardNotNow,
  MobileNativeChatPromptCardTitle
} from './MobileNativeChatPromptCardTitle'

// Option sends are keyed by their payload; the footer's cancel by a key no payload can take.
const CANCEL = '\0cancel'

/** Every approval on the phone (the agent's own, a worker's, a paired server's): the ask card's
 *  anatomy, the request in the chat's code style, and the answers as rows of one group. */
function MobileNativeChatPermissionImpl({
  permission,
  onRespond,
  onCancel,
  onCollapse,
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
  /** Under the request: what the card's owner adds, e.g. a worker prompt's countdown. */
  note?: ReactNode
  /** Opens the worker that asked, from the card's details. */
  onOpenWorker?: () => void
  /** Why the last answer didn't go. */
  notice?: string | null
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // An accepted answer keeps the card locked until the host retires it (the card remounts).
  const { pending, run } = useMobilePendingControl<string>({ holdAccepted: true })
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
  return (
    <View
      testID="native-chat-approval-card"
      className={ASK_CLASS.card}
      onLayout={answersFloor.onCardLayout}
    >
      <ScrollView className={ASK_CLASS.scroll} nestedScrollEnabled>
        <MobileNativeChatPromptCardTitle
          icon={<Icon icon={ShieldQuestion} size={TITLE_GLYPH_SIZE} color={colors.foreground} />}
        >
          {/* Plain text: a tool or server name is never markup. */}
          <Text variant="headline">{title}</Text>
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
        className="shrink grow-0"
        style={answersFloor.answersStyle}
        contentContainerClassName="px-3"
        onContentSizeChange={answersFloor.onAnswersSize}
        nestedScrollEnabled
      >
        {decline.hint}
        {!decline.typed && (permission.options.length > 0 || onAnswerInTerminal) ? (
          <MobileNativeChatPromptCardGroup inset="edge">
            {permission.options.map((option) => {
              const opensUrl =
                url !== null &&
                structuredApprovalOptionId(option.send) === URL_APPROVAL_OPEN_OPTION_ID
              return (
                <MobileNativeChatPromptChoiceRow
                  key={`${option.send}:${option.label}`}
                  label={optionLabel(option)}
                  destructive={option.declines}
                  pending={pending === option.send}
                  disabled={submitting || newerSubject || (opensUrl && !canOpenUrlRequestPage(url))}
                  onPress={() => respond(option, opensUrl)}
                />
              )
            })}
            {permission.options.length === 0 && onAnswerInTerminal ? (
              <MobileNativeChatPromptChoiceRow
                key="terminal"
                label={t('chat.promptCard.answerInTerminal', 'Answer in terminal')}
                onPress={onAnswerInTerminal}
              />
            ) : null}
          </MobileNativeChatPromptCardGroup>
        ) : null}
      </ScrollView>
      {(!decline.typed && (onCollapse || cancel)) || notice ? (
        // The bar's own gap above the rows' group is the answers' scroll edge.
        <View className={cn(ASK_CLASS.footer, 'mt-2')}>
          {decline.typed ? null : (
            <MobileNativeChatPromptCardNotNow
              // Folding writes nothing; a card that can't fold offers its cancel, which stops the turn.
              onFold={onCollapse}
              onCancel={cancel}
              cancelStops
              pending={pending === CANCEL}
              disabled={submitting}
            />
          )}
          {notice ? (
            <Text
              variant="caption"
              tone="danger"
              className="shrink text-center"
              accessibilityRole="alert"
            >
              {notice}
            </Text>
          ) : null}
        </View>
      ) : decline.line ? null : (
        <View className="h-3" />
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
    <View testID="native-chat-approval-content" className="mt-0.5 gap-1.5">
      {permission.description ? <ContextLine>{permission.description}</ContextLine> : null}
      {permission.decisionReason ? (
        <ContextLine>
          <LineLabel>{t('chat.permission.reason', 'Reason: ')}</LineLabel>
          {permission.decisionReason}
        </ContextLine>
      ) : null}
      {neededPath ? (
        <ContextLine>
          <LineLabel>{t('chat.permission.needsAccessTo', 'Needs access to: ')}</LineLabel>
          {neededPath}
        </ContextLine>
      ) : null}
      {isPlanApprovalSubject(permission.subject) ? (
        <View className="px-4">
          <MobileNativeChatMarkdown content={permission.subject.text} />
          {permission.subject.filePath ? (
            <Text variant="mono" tone="muted" className="mt-2">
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
        <View className={NOTE_CLASS}>{note}</View>
      ) : null}
      {newerSubject ? (
        <ContextLine testID="native-chat-approval-needs-newer-orca">
          {t('chat.permission.newerVersionRequired', 'This request needs a newer version of Orca.')}
        </ContextLine>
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
  const colors = useUiColors()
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
        <View className="rounded-md bg-fill px-3 py-2">
          <Text selectable variant="mono">
            {expanded ? text : preview}
          </Text>
        </View>
      ) : null}
      {otherArguments ? (
        <Text selectable variant="mono" tone="muted">
          {otherArguments}
        </Text>
      ) : null}
      {note ? <View className={NOTE_CLASS}>{note}</View> : null}
      {hasMore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
          hitSlop={8}
          className={DETAILS_ROW_CLASS}
        >
          <Text variant="subhead" weight="semibold" tone="muted">
            {expanded ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
          </Text>
          <View className={expanded ? 'rotate-180' : undefined}>
            <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
          </View>
        </Pressable>
      ) : null}
      {expanded && onOpenWorker ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenWorker}
          hitSlop={8}
          className={DETAILS_ROW_CLASS}
        >
          <Text variant="subhead" weight="semibold">
            {t('chat.workerApproval.openWorker', 'Open worker')}
          </Text>
        </Pressable>
      ) : null}
    </>
  )
}

// Words sit on the title's text edge (16 + 20 + 12); the command and a plan take the card's width.
const NOTE_CLASS = 'pr-4 pl-12'
const DETAILS_ROW_CLASS = 'ml-12 flex-row items-center gap-0.5 self-start active:opacity-85'

function ContextLine({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <Text variant="subhead" tone="muted" className="pr-4 pl-12" testID={testID}>
      {children}
    </Text>
  )
}

function LineLabel({ children }: { children: string }) {
  return (
    <Text variant="subhead" weight="semibold">
      {children}
    </Text>
  )
}

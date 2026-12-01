// A Needs you row's answers, under its ask: the options as chips, the quiet last one (Other…, Deny,
// Decline) without a fill. Each answer goes through the same call its own card makes: an item's quick
// reply, a chat's approval or question response, a worker's approval answer, an access decision.
import { useEffect, useRef, type ReactNode } from 'react'
import { View } from 'react-native'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { encodeAgentSessionQuestionAnswers } from '../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionAnswers } from '../../../../src/shared/native-chat/input/questions/structured-agent-question-card'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  isNewerApprovalSubject,
  isUrlApprovalSubject
} from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import { FilterChip } from '../../components/nav-bar/FilterChip'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredAgentMutate } from '../../session/native-chat/agent-session/use-mobile-structured-agent-mutation'
import {
  projectStructuredPermission,
  projectStructuredQuestion,
  type StructuredApprovalItem,
  type StructuredQuestionItem
} from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'
import { useMobileStructuredPromptResponses } from '../../session/native-chat/input/prompts/use-mobile-structured-prompt-responses'
import { useMobileWorkerApprovals } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import { commentOnBotItem } from './bot-item-operations'
import { botItemOpenAsk } from './MobileBotItemAskCard'
import { botItemWriteFailure } from './use-bot-item-moves'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { ToastContent } from '../../components/feedback/toast-content'
import {
  flushNeedsYouAnswers,
  holdNeedsYouAnswer,
  settleNeedsYouAnswers,
  useNeedsYouAnswered,
  type NeedsYouSend
} from './needs-you-held-answers'
import { needsYouAskIdentity, needsYouItemIdentity, type PhoneAsk } from './phone-needs-you-asks'
import { readWaitingChatRequest, useWaitingChatRequest } from './waiting-chat-current-request'

/** Holds one answer: what its toast says, and the send that goes once its Undo has passed. */
export type NeedsYouAnswer = (toast: string, send: NeedsYouSend) => void

const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

type Choice = { label: string; quiet?: boolean; onPress: () => void }

function NeedsYouChips({
  choices,
  title,
  disabled
}: {
  choices: readonly Choice[]
  /** The row's title, for each chip's spoken label. */
  title: string
  disabled: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.chips}>
      {choices.map((choice) => (
        <FilterChip
          key={choice.label}
          label={choice.label}
          variant={choice.quiet ? 'quiet' : 'answer'}
          disabled={disabled}
          accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
            action: choice.label,
            title
          })}
          onPress={choice.onPress}
        />
      ))}
    </View>
  )
}

const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

const askChanged = (t: Translate): string =>
  t('bots.needs.changed', 'It changed before your answer went. Check it again.')

/** An item's waiting ask: one question with single picks answers from the row, as its quick reply;
 *  anything more opens the item's answer card. */
export function ItemAskAnswers({
  item,
  client,
  hostName,
  disabled,
  answer,
  onOpen
}: {
  item: BotItem
  client: RpcClient | null
  hostName: string
  disabled: boolean
  answer: NeedsYouAnswer
  onOpen: () => void
}) {
  const t = useMobileTranslation()
  const questionIds = useRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const ask = botItemOpenAsk(item, [])
  if (!ask) {
    return null
  }
  const [only] = ask.shape.decisions
  const single = ask.shape.decisions.length === 1 && only && !only.multi && only.replies.length > 0
  const send =
    (text: string): NeedsYouSend =>
    async () => {
      if (!client) {
        return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
      }
      const outcome = await commentOnBotItem(
        client,
        item.uid,
        text,
        questionIds ? { questionId: ask.askId } : {}
      )
      return outcome.kind === 'done'
        ? null
        : outcome.kind === 'refused' && outcome.code === 'item_changed'
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botItemWriteFailure(outcome, hostName, t)
    }
  const choices: Choice[] = single
    ? [
        ...only.replies.map((reply) => ({
          label: reply.label,
          onPress: () => answer(sent(t, reply.label), send(reply.label))
        })),
        { label: t('chat.ask.other', 'Other…'), quiet: true, onPress: onOpen }
      ]
    : [{ label: t('bots.needs.answer', 'Answer…'), quiet: true, onPress: onOpen }]
  return <NeedsYouChips choices={choices} title={item.title} disabled={disabled} />
}

/** A chat's own approval or question, read as its card reads it and answered through its card's
 *  response code; the prompt is read again first, and an answer to one that moved on isn't sent. */
export function ChatAskAnswers({
  sessionId,
  title,
  client,
  disabled,
  answer,
  onOpen
}: {
  sessionId: string
  title: string
  client: RpcClient | null
  disabled: boolean
  answer: NeedsYouAnswer
  onOpen: () => void
}) {
  const t = useMobileTranslation()
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const request = useWaitingChatRequest(client, sessionId)
  const stateRef = useRef(EMPTY_STRUCTURED_AGENT_SESSION)
  const sendError = useRef<string | null>(null)
  const onSendError = (message: string): void => {
    sendError.current = message
  }
  const mutate = useMobileStructuredAgentMutate({
    client,
    sessionId,
    enabled: true,
    stateRef,
    onSendError
  })
  const prompt = request?.prompt ?? null
  const { respondPermission, respondQuestion } = useMobileStructuredPromptResponses({
    ...(prompt?.body.kind === 'approval' ? { approvalItemId: prompt.itemId } : {}),
    ...(prompt?.body.kind === 'question' ? { questionItemId: prompt.itemId } : {}),
    stateRef,
    mutate,
    questionAnswersSupported: structuredAgentSessionHostSupport(capabilities ?? []).questionAnswers,
    onSendError
  })
  if (!request || !prompt) {
    return null
  }
  const send =
    (respond: () => Promise<boolean>): NeedsYouSend =>
    async () => {
      if (!client) {
        return somethingWrong(t)
      }
      // Answer only the prompt the row showed, under the fence it was read with.
      const now = await readWaitingChatRequest(client, sessionId).result
      if (
        now.fence !== request.fence ||
        now.prompt?.itemId !== prompt.itemId ||
        now.prompt.revision !== prompt.revision
      ) {
        return askChanged(t)
      }
      stateRef.current = {
        ...EMPTY_STRUCTURED_AGENT_SESSION,
        fence: now.fence,
        currentRequests: [now.prompt]
      }
      sendError.current = null
      return (await respond()) ? null : (sendError.current ?? somethingWrong(t))
    }
  const other = { label: t('chat.ask.other', 'Other…'), quiet: true, onPress: onOpen }
  let choices: Choice[]
  if (prompt.body.kind === 'approval') {
    const permission = projectStructuredPermission(prompt as StructuredApprovalItem)
    if (
      !permission ||
      isUrlApprovalSubject(permission.subject) ||
      isNewerApprovalSubject(permission.subject)
    ) {
      return null
    }
    const options = permission.options.map((option) => ({
      label: option.label,
      quiet: option.declines === true,
      onPress: () =>
        answer(
          sent(t, option.label),
          send(() => respondPermission(option.send))
        )
    }))
    // The refusal goes last, quiet, as the card draws it apart.
    choices = [...options.filter((option) => !option.quiet), ...options.filter((o) => o.quiet)]
  } else {
    const question = projectStructuredQuestion(prompt as StructuredQuestionItem)
    if (!question) {
      return null
    }
    const [only, ...more] = question.questions ?? []
    // A group of one, as Claude asks even a single question, answers as the card answers a group.
    const picks: { label: string; token: string }[] = !question.questions
      ? question.options.map((label, index) => ({ label, token: question.optionTokens[index]! }))
      : only && more.length === 0 && !only.multiSelect
        ? only.options.map((option, index) => ({
            label: option.label,
            token: encodeAgentSessionQuestionAnswers(
              structuredQuestionAnswers([only], [{ indices: [index] }]) ?? []
            )
          }))
        : []
    choices =
      picks.length > 0
        ? [
            ...picks.map(({ label, token }) => ({
              label,
              onPress: () =>
                answer(
                  sent(t, label),
                  send(() => respondQuestion(token, question.prompt))
                )
            })),
            other
          ]
        : [{ ...other, label: t('bots.needs.answer', 'Answer…') }]
  }
  return <NeedsYouChips choices={choices} title={title} disabled={disabled} />
}

/** A worker's open permission prompt, from its coordinator chat's approvals stream: Allow, then Deny. */
export function WorkerApprovalAnswers({
  worker,
  coordinatorSessionId,
  title,
  client,
  disabled,
  answer
}: {
  worker: BotChatTreeWorker
  coordinatorSessionId: string
  title: string
  client: RpcClient | null
  disabled: boolean
  answer: NeedsYouAnswer
}) {
  const t = useMobileTranslation()
  const answerError = useRef<string | null>(null)
  const approvals = useMobileWorkerApprovals({
    client,
    connState: disabled ? 'disconnected' : 'connected',
    sessionId: coordinatorSessionId,
    onAnswerError: (message) => {
      answerError.current = message
    }
  })
  const entry = approvals.open.find((open) => open.approval.worker.dispatchId === worker.dispatchId)
  if (!entry) {
    return null
  }
  const choices = entry.approval.allowedActions.map((decision) => {
    const label =
      decision === 'allow'
        ? t('chat.workerApproval.allow', 'Allow')
        : t('chat.workerApproval.deny', 'Deny')
    return {
      label,
      quiet: decision !== 'allow',
      onPress: () =>
        answer(sent(t, label), async () => {
          answerError.current = null
          return (await approvals.answer(entry, decision))
            ? null
            : (answerError.current ?? somethingWrong(t))
        })
    }
  })
  return (
    <NeedsYouChips
      choices={[...choices.filter((c) => !c.quiet), ...choices.filter((c) => c.quiet)]}
      title={title}
      disabled={disabled}
    />
  )
}

/** An access request: Give access opens its confirm, which says who gets what; Decline answers here. */
export function AccessAnswers({
  request,
  title,
  disabled,
  onReview,
  answer,
  decline
}: {
  request: ConnectorAccessRequest
  title: string
  disabled: boolean
  onReview: () => void
  answer: NeedsYouAnswer
  /** Declines it; resolves whether the host took it, its own toast saying why not. Absent where the
   *  list can't. */
  decline: ((request: ConnectorAccessRequest) => Promise<boolean>) | undefined
}) {
  const t = useMobileTranslation()
  const declined = t('chat.botCards.request.declined', 'Declined')
  return (
    <NeedsYouChips
      choices={[
        { label: t('bots.access.confirm', 'Give access'), onPress: onReview },
        ...(decline
          ? [
              {
                label: t('bots.access.decline', 'Decline'),
                quiet: true,
                onPress: () => answer(declined, async () => ((await decline(request)) ? null : ''))
              }
            ]
          : [])
      ]}
      title={title}
      disabled={disabled}
    />
  )
}

/** The list's rows less those answered here, and each row's answer: held behind an Undo toast. Rows
 *  the reads no longer show as answered settle; closing the list sends what it holds. */
export function useNeedsYouAnswerRows<Row extends { key: string; ask?: PhoneAsk; item?: BotItem }>(
  listed: readonly Row[],
  showToast: (toast: string | ToastContent) => void
): { rows: Row[]; answerFor: (row: Row) => NeedsYouAnswer } {
  const t = useMobileTranslation()
  const answered = useNeedsYouAnswered()
  const identity = (row: Row): string =>
    row.ask ? needsYouAskIdentity(row.ask) : needsYouItemIdentity(row.item!)
  const settleKey = JSON.stringify(listed.map((row) => [row.key, identity(row)]))
  useEffect(() => {
    settleNeedsYouAnswers(new Map(JSON.parse(settleKey) as [string, string][]))
  }, [settleKey])
  useEffect(() => () => void flushNeedsYouAnswers(), [])
  return {
    rows: listed.filter((row) => !answered(row.key, identity(row))),
    answerFor: (row) => (toast, send) => {
      const { undo } = holdNeedsYouAnswer(row.key, identity(row), send, (message) => {
        if (message) {
          showToast(message)
        }
      })
      showToast({ message: toast, action: { label: t('bots.access.undo', 'Undo'), onPress: undo } })
    }
  }
}

/** A chat's own approval or question, or a worker's approval: the answers under its row, if any. */
export function askAnswers(
  ask: PhoneAsk,
  sessionId: string | null,
  props: Omit<Parameters<typeof ChatAskAnswers>[0], 'sessionId'>
): ReactNode {
  if (sessionId !== null && (ask.approval || ask.question)) {
    return <ChatAskAnswers sessionId={sessionId} {...props} />
  }
  if (ask.approval && ask.open && 'worker' in ask.open && ask.open.worker.dispatchId) {
    return (
      <WorkerApprovalAnswers
        worker={ask.open.worker}
        coordinatorSessionId={ask.open.coordinator}
        {...props}
      />
    )
  }
  return null
}

const stylesSheet = themedStyleSheet(() => ({
  // Under its row from the title's start to the trailing edge; each pill's 44 pt touch box already
  // spaces it from the row's last line, which keeps its own bottom padding.
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    marginTop: -spacing.sm,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: spacing.xs
  }
}))

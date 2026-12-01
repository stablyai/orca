// A Needs you row's answers, under its ask (MobileBotNeedsYouChips). Each goes through the same call its
// own card makes: an item's quick reply, a chat's approval or question response, an access decision, a
// worker's approval answer (MobileBotWorkerApprovalAnswers).
import { useRef, type ReactNode } from 'react'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import {
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import { encodeAgentSessionQuestionAnswers } from '../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionAnswers } from '../../../../src/shared/native-chat/input/questions/structured-agent-question-card'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  isNewerApprovalSubject,
  isUrlApprovalSubject
} from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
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
import { commentOnBotItem } from './bot-item-operations'
import { botItemOpenAsk } from './MobileBotItemAskCard'
import { botItemWriteFailure } from './use-bot-item-moves'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { ToastContent } from '../../components/feedback/toast-content'
import {
  holdNeedsYouAnswer,
  useNeedsYouAnswered,
  type NeedsYouSend
} from './needs-you-held-answers'
import {
  NeedsYouChips,
  sent,
  somethingWrong,
  type Choice,
  type NeedsYouAnswer
} from './MobileBotNeedsYouChips'

export type { NeedsYouAnswer }
import { WorkerApprovalAnswers, WorkerApprovalStreams } from './MobileBotWorkerApprovalAnswers'
import { needsYouAskIdentity, needsYouItemIdentity, type PhoneAsk } from './phone-needs-you-asks'
import { readWaitingChatRequest, useWaitingChatRequest } from './waiting-chat-current-request'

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
  const requestIds = useRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  const ask = botItemOpenAsk(item, [])
  if (!ask) {
    return null
  }
  const [only] = ask.shape.decisions
  const single = ask.shape.decisions.length === 1 && only && !only.multi && only.replies.length > 0
  const send =
    (text: string, reply: number): NeedsYouSend =>
    async () => {
      if (!client) {
        return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
      }
      const outcome = await commentOnBotItem(client, item.uid, text, {
        ...(questionIds ? { questionId: ask.askId } : {}),
        // The same reply to the same ask is one comment, however often a lost answer is sent again.
        ...(requestIds ? { requestId: `needs-you:${ask.askId}:${reply}` } : {})
      })
      return outcome.kind === 'done'
        ? null
        : outcome.kind === 'refused' && outcome.code === 'item_changed'
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botItemWriteFailure(outcome, hostName, t)
    }
  const choices: Choice[] = single
    ? [
        ...only.replies.map((reply, index) => ({
          label: reply.label,
          onPress: () => answer(sent(t, reply.label), send(reply.label, index))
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
      const now = await readWaitingChatRequest(client, sessionId).result.catch(() => null)
      if (!now) {
        return somethingWrong(t)
      }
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

/** The list's rows less those answered here, each row's answer (held behind an Undo toast), and the
 *  worker approval streams its rows read. */
export function useNeedsYouAnswerRows<Row extends { key: string; ask?: PhoneAsk; item?: BotItem }>(
  listed: readonly Row[],
  showToast: (toast: string | ToastContent) => void,
  client: RpcClient | null,
  disabled: boolean
): { rows: Row[]; answerFor: (row: Row) => NeedsYouAnswer; streams: ReactNode } {
  const t = useMobileTranslation()
  const answered = useNeedsYouAnswered()
  const identity = (row: Row): string =>
    row.ask ? needsYouAskIdentity(row.ask) : needsYouItemIdentity(row.item!)
  const rows = listed.filter((row) => !answered(row.key, identity(row)))
  return {
    rows,
    streams: (
      <WorkerApprovalStreams
        asks={rows.map((row) => row.ask)}
        client={client}
        disabled={disabled}
      />
    ),
    answerFor: (row) => (toast, send) => {
      const { undo } = holdNeedsYouAnswer(row.key, identity(row), send, (message) => {
        if (message) {
          showToast(message)
        }
      })
      showToast({
        message: toast,
        action: {
          label: t('bots.access.undo', 'Undo'),
          onPress: () => {
            if (!undo()) {
              showToast(t('bots.needs.alreadySent', 'It was already sent.'))
            }
          }
        }
      })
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
  // Whether a worker waits on an approval shows in its coordinator's stream, not always in its dot.
  if (ask.open && 'worker' in ask.open && ask.open.worker.dispatchId) {
    return (
      <WorkerApprovalAnswers
        worker={ask.open.worker}
        coordinatorSessionId={ask.open.coordinator}
        title={props.title}
        disabled={props.disabled}
        answer={props.answer}
      />
    )
  }
  return null
}

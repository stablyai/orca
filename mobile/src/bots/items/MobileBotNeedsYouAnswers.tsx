// A Needs you row's answers, as chips under it (MobileBotNeedsYouChips). Each goes through the call its
// own card makes: an item's quick reply, a chat's approval or question response, an access decline, a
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
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import type { ToastContent } from '../../components/feedback/toast-content'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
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
import {
  holdNeedsYouAnswer,
  type NeedsYouAnswer,
  type NeedsYouSend
} from './needs-you-held-answers'
import {
  NeedsYouChips,
  sent,
  somethingWrong,
  type Choice,
  type RowAnswers
} from './MobileBotNeedsYouChips'
import { WorkerApprovalAnswers } from './MobileBotWorkerApprovalAnswers'
import type { PhoneAsk } from './phone-needs-you-asks'
import { readWaitingChatRequest, useWaitingChatRequest } from './waiting-chat-current-request'

type AskProps = RowAnswers & { client: RpcClient | null; onOpen: () => void }
type ItemProps = Omit<AskProps, 'title'> & { item: BotItem; hostName: string }
type ChatProps = AskProps & { sessionId: string }

/** One question with single picks answers as the item's quick reply; anything more opens the item. */
export function ItemAskAnswers({ item, hostName, client, disabled, answer, onOpen }: ItemProps) {
  const t = useMobileTranslation()
  const questionIds = useRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const requestIds = useRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  const ask = botItemOpenAsk(item, [])
  if (!ask) {
    return null
  }
  const [only, ...more] = ask.shape.decisions
  const replies = only && more.length === 0 && !only.multi ? only.replies : []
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
  const choices = replies.map(({ label }, index) => ({
    label,
    onPress: () => answer(sent(t, label), send(label, index))
  }))
  return <NeedsYouChips choices={choices} onOpen={onOpen} title={item.title} disabled={disabled} />
}

const isApproval = (
  prompt: StructuredApprovalItem | StructuredQuestionItem
): prompt is StructuredApprovalItem => prompt.body.kind === 'approval'

/** A chat's own approval or question, answered through its card's response code once a fresh read
 *  shows the same prompt under the same fence. */
function ChatAskAnswers({ sessionId, title, client, disabled, answer, onOpen }: ChatProps) {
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
  const choice = (label: string, respond: () => Promise<boolean>, quiet = false): Choice => ({
    label,
    quiet,
    onPress: () =>
      answer(sent(t, label), async () => {
        const now = client
          ? await readWaitingChatRequest(client, sessionId).result.catch(() => null)
          : null
        if (!now) {
          return somethingWrong(t)
        }
        if (
          now.fence !== request.fence ||
          now.prompt?.itemId !== prompt.itemId ||
          now.prompt.revision !== prompt.revision
        ) {
          return t('bots.needs.changed', 'It changed before your answer went. Check it again.')
        }
        stateRef.current = {
          ...EMPTY_STRUCTURED_AGENT_SESSION,
          fence: now.fence,
          currentRequests: [now.prompt]
        }
        sendError.current = null
        return (await respond()) ? null : (sendError.current ?? somethingWrong(t))
      })
  })
  if (isApproval(prompt)) {
    const permission = projectStructuredPermission(prompt)
    if (
      !permission ||
      isUrlApprovalSubject(permission.subject) ||
      isNewerApprovalSubject(permission.subject)
    ) {
      return null
    }
    const choices = permission.options.map((option) =>
      choice(option.label, () => respondPermission(option.send), option.declines === true)
    )
    return <NeedsYouChips choices={choices} title={title} disabled={disabled} />
  }
  const question = projectStructuredQuestion(prompt)
  if (!question) {
    return null
  }
  const [only, ...more] = question.questions ?? []
  // A group of one, as Claude asks even a single question, answers as the card answers a group.
  const picks: [label: string, token: string][] = !question.questions
    ? question.options.map((label, index) => [label, question.optionTokens[index]!])
    : only && more.length === 0 && !only.multiSelect
      ? only.options.map(({ label }, index) => [
          label,
          encodeAgentSessionQuestionAnswers(
            structuredQuestionAnswers([only], [{ indices: [index] }]) ?? []
          )
        ])
      : []
  const choices = picks.map(([label, token]) =>
    choice(label, () => respondQuestion(token, question.prompt))
  )
  return <NeedsYouChips choices={choices} onOpen={onOpen} title={title} disabled={disabled} />
}

/** Give access opens its confirm, which says who gets what; Decline answers here. */
export function AccessAnswers({
  request,
  title,
  disabled,
  onReview,
  answer,
  decline
}: RowAnswers & {
  request: ConnectorAccessRequest
  onReview: () => void
  /** Resolves whether the host took it, its own toast saying why not; absent where the list can't. */
  decline: ((request: ConnectorAccessRequest) => Promise<boolean>) | undefined
}) {
  const t = useMobileTranslation()
  const choices: Choice[] = [{ label: t('bots.access.confirm', 'Give access'), onPress: onReview }]
  if (decline) {
    choices.push({
      label: t('bots.access.decline', 'Decline'),
      quiet: true,
      onPress: () =>
        answer(t('chat.botCards.request.declined', 'Declined'), async () =>
          (await decline(request)) ? null : ''
        )
    })
  }
  return <NeedsYouChips choices={choices} title={title} disabled={disabled} />
}

/** Holds a row's answer, `key` naming its ask, behind a toast with Undo. */
export function useNeedsYouAnswer(
  showToast: (toast: string | ToastContent) => void
): (key: string) => NeedsYouAnswer {
  const t = useMobileTranslation()
  return (key) => (toast, send) => {
    const { undo } = holdNeedsYouAnswer(key, send)
    const onPress = (): void => {
      if (!undo()) {
        showToast(t('bots.needs.alreadySent', 'It was already sent.'))
      }
    }
    showToast({ message: toast, action: { label: t('bots.access.undo', 'Undo'), onPress } })
  }
}

/** A chat's own approval or question, or a worker's approval: the answers under its row, if any. */
export function askAnswers(ask: PhoneAsk, sessionId: string | null, props: AskProps): ReactNode {
  if (sessionId !== null && (ask.approval || ask.question)) {
    return <ChatAskAnswers sessionId={sessionId} {...props} />
  }
  // Whether a worker waits on an approval shows in its coordinator's stream, not always in its dot.
  if (ask.open && 'worker' in ask.open && ask.open.worker.dispatchId) {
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

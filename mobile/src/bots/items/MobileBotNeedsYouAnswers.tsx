// A Needs you row's answers, as chips under it (MobileBotNeedsYouChips). Each goes through the call its
// own card makes: an item's quick reply, a chat's approval or question response, an access decline, a
// worker's approval answer (MobileBotWorkerApprovalAnswers).
import { useRef } from 'react'
import { Text, View } from 'react-native'
import { isOpenBotItemStatus, type BotItem } from '../../../../src/shared/bots/bot-items'
import {
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import { encodeAgentSessionQuestionAnswers } from '../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionAnswers } from '../../../../src/shared/native-chat/input/questions/structured-agent-question-card'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject
} from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import type { ToastContent } from '../../components/feedback/toast-content'
import { LIST_LEADING_INSET, LIST_ROW_PADDING } from '../../components/list/ListGroup'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredAgentMutate } from '../../session/native-chat/agent-session/use-mobile-structured-agent-mutation'
import type { MobileChatPermission } from '../../session/native-chat/input/prompts/mobile-native-chat-permission'
import type { MobileChatQuestion } from '../../session/native-chat/input/prompts/mobile-native-chat-question'
import {
  projectStructuredPermission,
  projectStructuredQuestion,
  type StructuredApprovalItem,
  type StructuredQuestionItem
} from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'
import { useMobileStructuredPromptResponses } from '../../session/native-chat/input/prompts/use-mobile-structured-prompt-responses'
import { commentOnBotItem, readBotItem } from './bot-item-operations'
import { botItemOpenAsk } from './MobileBotItemAskCard'
import { botItemWriteFailure } from './use-bot-item-moves'
import {
  holdNeedsYouAnswer,
  type HoldNeedsYouAnswerOptions,
  type NeedsYouAnswer,
  type NeedsYouSend
} from './needs-you-held-answers'
import {
  NeedsYouApprovalContext,
  NeedsYouChips,
  sent,
  somethingWrong,
  type Choice,
  type RowAnswers
} from './MobileBotNeedsYouChips'
import {
  readWaitingChatRequest,
  useWaitingChatRequest,
  type WaitingChatRequest
} from './waiting-chat-current-request'

type AskProps = RowAnswers & { client: RpcClient | null; onOpen: () => void }
type ItemProps = Omit<AskProps, 'title'> & { item: BotItem; hostName: string }
type ChatProps = AskProps & {
  sessionId: string
  /** Pre-read live request from the enclosing row, so row copy and chips share one bound prompt. */
  request?: WaitingChatRequest | null
  summaryShownInRow?: boolean
}

export type ResolvedChatAsk =
  | {
      kind: 'approval'
      fence: number
      prompt: StructuredApprovalItem
      line: string
      permission: MobileChatPermission
    }
  | {
      kind: 'question'
      fence: number
      prompt: StructuredQuestionItem
      line: string
      question: MobileChatQuestion
      picks: [label: string, token: string][]
    }

const isApproval = (
  prompt: StructuredApprovalItem | StructuredQuestionItem
): prompt is StructuredApprovalItem => prompt.body.kind === 'approval'

/** Projects a live chat request into its bound inline prompt; returns null when the full card is required. */
export function resolveChatAsk(
  request: WaitingChatRequest | null,
  t: Translate
): ResolvedChatAsk | null {
  const prompt = request?.prompt ?? null
  if (!request || !prompt) {
    return null
  }
  if (isApproval(prompt)) {
    const permission = projectStructuredPermission(prompt)
    // Plan, URL, and unknown newer-host subjects require the full approval card for informed consent.
    if (
      !permission ||
      permission.options.length === 0 ||
      isPlanApprovalSubject(permission.subject) ||
      isUrlApprovalSubject(permission.subject) ||
      isNewerApprovalSubject(permission.subject)
    ) {
      return null
    }
    const line = permission.title.trim() || permission.toolName?.trim() || ''
    if (!line && !permission.detail && !permission.description) {
      return null
    }
    return { kind: 'approval', fence: request.fence, prompt, line, permission }
  }
  const question = projectStructuredQuestion(prompt)
  if (!question) {
    return null
  }
  const [only, ...more] = question.questions ?? []
  const line = !question.questions
    ? question.question
    : only && more.length === 0
      ? only.question
      : t('bots.needs.questions', '{{count}} questions', { count: question.questions.length })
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
  return { kind: 'question', fence: request.fence, prompt, line, question, picks }
}

/** One question with single picks answers as the item's quick reply when the host fences replies by
 *  questionId; hosts without that capability open the full item instead. */
export function ItemAskAnswers({ item, hostName, client, disabled, answer, onOpen }: ItemProps) {
  const t = useMobileTranslation()
  const questionIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const requestIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  const ask = botItemOpenAsk(item, [])
  if (!ask || !questionIds) {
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
      // Verify the item is still open on the same ask before posting, including on hosts released
      // before server-side closed/ended questionId refusals.
      const fresh = await readBotItem(client, item.uid, { newest: true })
      if (fresh.kind === 'failed') {
        return fresh.notFound
          ? t('bots.needs.changed', 'It changed before your answer went. Check it again.')
          : somethingWrong(t)
      }
      const openAsk = botItemOpenAsk(fresh.value.item, fresh.value.events)
      if (!isOpenBotItemStatus(fresh.value.item.status) || openAsk?.askId !== ask.askId) {
        return t('bots.needs.changed', 'It changed before your answer went. Check it again.')
      }
      const outcome = await commentOnBotItem(client, item.uid, text, {
        questionId: ask.askId,
        // The same reply to the same ask is one comment, however often a lost answer is sent again.
        ...(requestIds ? { requestId: `needs-you:${ask.askId}:${reply}` } : {})
      })
      return outcome.kind === 'done'
        ? null
        : outcome.kind === 'refused' && outcome.code === 'item_changed'
          ? outcome.message ||
            t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botItemWriteFailure(outcome, hostName, t)
    }
  const choices = replies.map(({ label }, index) => ({
    key: `${ask.askId}:${index}`,
    label,
    onPress: () => answer(sent(t, label), send(label, index))
  }))
  return <NeedsYouChips choices={choices} onOpen={onOpen} title={item.title} disabled={disabled} />
}

/** A chat's own approval or question, answered through its card's response code once a fresh read
 *  shows the same prompt under the same fence. */
export function ChatAskAnswers({
  sessionId,
  request: providedRequest,
  summaryShownInRow = false,
  title,
  client,
  disabled,
  answer,
  onOpen
}: ChatProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const polledRequest = useWaitingChatRequest(
    providedRequest === undefined ? client : null,
    sessionId
  )
  const request = providedRequest !== undefined ? providedRequest : polledRequest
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
  const resolved = resolveChatAsk(request, t)
  const prompt = resolved?.prompt ?? null
  const { respondPermission, respondQuestion } = useMobileStructuredPromptResponses({
    ...(prompt?.body.kind === 'approval' ? { approvalItemId: prompt.itemId } : {}),
    ...(prompt?.body.kind === 'question' ? { questionItemId: prompt.itemId } : {}),
    stateRef,
    mutate,
    questionAnswersSupported: structuredAgentSessionHostSupport(capabilities ?? []).questionAnswers,
    onSendError
  })
  if (!resolved) {
    return null
  }
  const choice = (
    key: string,
    label: string,
    respond: () => Promise<boolean>,
    quiet = false
  ): Choice => ({
    key,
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
          now.fence !== resolved.fence ||
          now.prompt?.itemId !== resolved.prompt.itemId ||
          now.prompt.revision !== resolved.prompt.revision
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
  if (resolved.kind === 'approval') {
    const choices = resolved.permission.options.map((option, index) =>
      choice(
        `${resolved.prompt.itemId}:${index}:${option.send}`,
        option.label,
        () => respondPermission(option.send),
        option.declines === true
      )
    )
    return (
      <View>
        {!summaryShownInRow && resolved.line ? (
          <Text testID="needs-you-chat-prompt-line" style={styles.summary}>
            {resolved.line}
          </Text>
        ) : null}
        <NeedsYouApprovalContext consent={resolved.permission} />
        <NeedsYouChips choices={choices} title={title} disabled={disabled} />
      </View>
    )
  }
  const choices = resolved.picks.map(([label, token], index) =>
    choice(`${resolved.prompt.itemId}:${index}`, label, () =>
      respondQuestion(token, resolved.question.prompt)
    )
  )
  return (
    <View>
      {!summaryShownInRow && resolved.line ? (
        <Text testID="needs-you-chat-prompt-line" style={styles.summary}>
          {resolved.line}
        </Text>
      ) : null}
      <NeedsYouChips choices={choices} onOpen={onOpen} title={title} disabled={disabled} />
    </View>
  )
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
  const choices: Choice[] = [
    { key: 'confirm', label: t('bots.access.confirm', 'Give access'), onPress: onReview }
  ]
  if (decline) {
    choices.push({
      key: 'decline',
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
  return (key) => (toast, send, options?: HoldNeedsYouAnswerOptions) => {
    const { undo } = holdNeedsYouAnswer(key, send, options)
    const onPress = (): void => {
      if (!undo()) {
        showToast(t('bots.needs.alreadySent', 'It was already sent.'))
      }
    }
    showToast({ message: toast, action: { label: t('bots.access.undo', 'Undo'), onPress } })
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  summary: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: spacing.xs
  }
}))

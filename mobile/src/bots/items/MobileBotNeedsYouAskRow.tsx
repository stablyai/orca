// One Needs you ask row: chats with live prompts and workers with live approvals bind both their
// row copy and their inline chips strictly to the live request object; async questions offer Skip.
import { botHomeChatTitle } from '../../../../src/shared/bots/chat-tree/bot-chat-tree-homes'
import { memo, useMemo, type ReactNode } from 'react'
import { View } from 'react-native'
import { CircleHelp, Shield } from 'lucide-react-native'
import { formatBotItemNumber } from '../../../../src/shared/bots/items/bot-items'
import { ListRow } from '../../components/list/ListGroup'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredAsyncQuestions } from '../../session/native-chat/agent-session/use-mobile-structured-async-questions'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { MobileBotItemOwnerLine, MobileBotRowAge } from './MobileBotItemRow'
import { ChatAskAnswers, resolveChatAsk } from './MobileBotNeedsYouAnswers'
import { useWorkerApprovalPrompt, WorkerApprovalAnswers } from './MobileBotWorkerApprovalAnswers'
import type { NeedsYouAnswer } from './needs-you-held-answers'
import { needsYouAskKey, type PhoneAsk } from './phone-needs-you-asks'
import { chatSessionId } from './use-phone-chat-prompts'
import { useWaitingChatRequest } from './waiting-chat-current-request'

/** In a group's list: the member an ask is from, with optional outside source label. */
export type PhoneAskOwner = { name: string; avatar: MobileBotAvatarSource; source?: string }

const NEED_GLYPH = { size: 17, strokeWidth: 2.1 } as const

/** The row's title: Home Chat as the Chats tab names it, else the chat's, worker's or item's own. */
function askRowTitle(ask: PhoneAsk, t: Translate): string {
  return ask.open && 'chat' in ask.open && ask.open.chat.origin === 'home'
    ? botHomeChatTitle(ask.open.chat.title, t('bots.chats.home', 'Home Chat'))
    : ask.title
}

/** The ask's title as read aloud: an item's number first, as the row shows it. */
function askTitle(ask: PhoneAsk, title: string): string {
  return ask.number === null ? title : `${formatBotItemNumber(ask.number)} ${title}`
}

/** One line: the worker that asks, then the tool and what it would run, or the question. */
function askLine(ask: PhoneAsk, t: Translate, question: string | undefined): string {
  const need = ask.approval
    ? ask.tool
      ? [ask.tool.name, ask.tool.input].filter(Boolean).join(' · ')
      : t('bots.needs.permission', 'Permission needed')
    : question || t('bots.needs.waiting', 'Waiting for you')
  const line = ask.open
    ? need
    : t('bots.needs.whereItRuns', '{{need}} · open it where it runs', { need })
  return ask.worker ? `${ask.worker} · ${line}` : line
}

type AskRowInputs = {
  ask: PhoneAsk
  now: number
  client: RpcClient | null
  disabled: boolean
  onSkipFailed: (message: string) => void
}

export type AskRowProps = AskRowInputs & {
  owner: PhoneAskOwner | undefined
  onOpen: () => void
  answer: NeedsYouAnswer
}

function AskRowShell({
  ask,
  owner,
  now,
  disabled,
  onOpen,
  title,
  line,
  approval,
  accessory,
  answers
}: {
  ask: PhoneAsk
  owner: PhoneAskOwner | undefined
  now: number
  disabled: boolean
  onOpen: () => void
  title: string
  line: string
  approval: boolean
  accessory?: ReactNode
  answers: ReactNode
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const hasAnswers = answers !== null && answers !== undefined
  const row = (
    <ListRow
      title={title}
      emphasis="content"
      titlePrefix={ask.number === null ? undefined : formatBotItemNumber(ask.number)}
      subtitle={owner ? undefined : line}
      subtitleLines={hasAnswers ? 3 : 1}
      detail={
        owner ? (
          <MobileBotItemOwnerLine owner={owner} line={line} lines={hasAnswers ? 3 : 1} />
        ) : undefined
      }
      leading={
        approval ? (
          <Shield {...NEED_GLYPH} color={colors.agentQuestion} />
        ) : (
          <CircleHelp {...NEED_GLYPH} color={colors.agentQuestion} />
        )
      }
      accessory={
        accessory ?? (ask.at !== null ? <MobileBotRowAge at={ask.at} now={now} /> : undefined)
      }
      disabled={disabled || !ask.open}
      accessibilityRole="button"
      accessibilityLabel={`${t('bots.needs.actionFor', '{{action}}: {{title}}', {
        action: t('bots.needs.open', 'Open'),
        title: askTitle(ask, title)
      })}${owner?.source ? `, ${owner.source}` : ''}`}
      onPress={onOpen}
    />
  )
  return (
    <View>
      {row}
      {answers}
    </View>
  )
}

/** A waiting chat row: while its live currentRequest is loaded and inline-answerable, both the
 *  row's displayed line/icon and its chips bind to that exact prompt (never status-feed prose). */
function ChatAskRow({ ask, sessionId, ...rest }: AskRowProps & { sessionId: string }) {
  const t = useMobileTranslation()
  const title = askRowTitle(ask, t)
  const request = useWaitingChatRequest(rest.client, sessionId)
  const resolved = resolveChatAsk(request, t)
  const line = resolved ? resolved.line : askLine(ask, t, ask.question ?? undefined)
  const approval = resolved ? resolved.kind === 'approval' : ask.approval
  const answers = resolved ? (
    <ChatAskAnswers
      sessionId={sessionId}
      request={request}
      summaryShownInRow
      title={askTitle(ask, title)}
      client={rest.client}
      disabled={rest.disabled}
      answer={rest.answer}
      onOpen={rest.onOpen}
    />
  ) : null
  return (
    <AskRowShell
      ask={ask}
      owner={rest.owner}
      now={rest.now}
      disabled={rest.disabled}
      onOpen={rest.onOpen}
      title={title}
      line={line}
      approval={approval}
      answers={answers}
    />
  )
}

/** A waiting worker row: Allow/Deny chips render only alongside the bound live approval summary. */
function WorkerAskRow({
  ask,
  worker,
  coordinatorSessionId,
  ...rest
}: AskRowProps & {
  worker: Extract<NonNullable<PhoneAsk['open']>, { worker: unknown }>['worker']
  coordinatorSessionId: string
}) {
  const t = useMobileTranslation()
  const title = askRowTitle(ask, t)
  const askKey = needsYouAskKey(ask)
  const prompt = useWorkerApprovalPrompt(coordinatorSessionId, worker.dispatchId ?? '', askKey)
  const line = prompt ? prompt.summaryLine : askLine(ask, t, undefined)
  const approval = prompt ? true : ask.approval
  const answers = prompt ? (
    <WorkerApprovalAnswers
      worker={worker}
      coordinatorSessionId={coordinatorSessionId}
      askKey={askKey}
      prompt={prompt}
      summaryShownInRow
      title={askTitle(ask, title)}
      disabled={rest.disabled}
      answer={rest.answer}
    />
  ) : null
  return (
    <AskRowShell
      ask={ask}
      owner={rest.owner}
      now={rest.now}
      disabled={rest.disabled}
      onOpen={rest.onOpen}
      title={title}
      line={line}
      approval={approval}
      answers={answers}
    />
  )
}

/** One ask without inline decision chips: async chat questions offer Skip, others open on tap. */
function PassiveAskRow({
  ask,
  sessionId,
  owner,
  now,
  client,
  disabled,
  onOpen,
  onSkipFailed
}: AskRowProps & { sessionId: string | null }) {
  const t = useMobileTranslation()
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const hostSupport = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []),
    [capabilities]
  )
  const { asyncQuestionSkip } = useMobileStructuredAsyncQuestions(
    { client, sessionId, enabled: sessionId !== null, hostSupport, agent: null },
    null
  )
  // A prompt the turn stopped for is the one it waits on, as on the desktop; Skip is for the others.
  const asked = ask.approval || ask.question ? undefined : asyncQuestionSkip?.awaiting
  const save = asyncQuestionSkip?.save
  const title = askRowTitle(ask, t)
  const line = askLine(ask, t, ask.question ?? asked?.text)
  const accessory =
    asked && save ? (
      <MobileBotTextButton
        label={t('chat.ask.skip', 'Skip')}
        accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
          action: t('chat.ask.skip', 'Skip'),
          title: askTitle(ask, title)
        })}
        disabled={disabled}
        onPress={() =>
          void save(asked.itemId).catch(() =>
            onSkipFailed(t('common.loadError.generic', 'Something went wrong. Try again.'))
          )
        }
      />
    ) : undefined
  return (
    <AskRowShell
      ask={ask}
      owner={owner}
      now={now}
      disabled={disabled}
      onOpen={onOpen}
      title={title}
      line={line}
      approval={ask.approval}
      accessory={accessory}
      answers={null}
    />
  )
}

/** One ask; routes chats with live prompts and workers with live approvals to request-bound rows. */
export const MobileBotNeedsYouAskRow = memo(function MobileBotNeedsYouAskRow({
  ownerOf,
  onOpenAsk,
  answerFor,
  ...row
}: AskRowInputs & {
  ownerOf?: (ask: PhoneAsk) => PhoneAskOwner | undefined
  onOpenAsk: (ask: PhoneAsk) => void
  answerFor: (key: string) => NeedsYouAnswer
}) {
  const { ask } = row
  const props: AskRowProps = {
    ...row,
    owner: ownerOf?.(ask),
    onOpen: () => onOpenAsk(ask),
    answer: answerFor(needsYouAskKey(ask))
  }
  const sessionId = ask.open && 'chat' in ask.open ? chatSessionId(ask.open.chat) : null
  if (sessionId !== null && (ask.approval || ask.question)) {
    return <ChatAskRow {...props} sessionId={sessionId} />
  }
  if (ask.open && 'worker' in ask.open && ask.open.worker.dispatchId) {
    return (
      <WorkerAskRow
        {...props}
        worker={ask.open.worker}
        coordinatorSessionId={ask.open.coordinator}
      />
    )
  }
  return <PassiveAskRow {...props} sessionId={sessionId} />
})

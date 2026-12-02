import { useMemo } from 'react'
import { View } from 'react-native'
import { CircleHelp, Shield } from 'lucide-react-native'
import { formatBotItemNumber } from '../../../../src/shared/bots/bot-items'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { PhoneAsk } from './phone-needs-you-asks'
import { askAnswers } from './MobileBotNeedsYouAnswers'
import type { NeedsYouAnswer } from './needs-you-held-answers'
import { chatSessionId } from './use-phone-chat-prompts'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredAsyncQuestions } from '../../session/native-chat/agent-session/use-mobile-structured-async-questions'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { MobileBotRowAge, MobileBotItemOwnerLine } from './MobileBotItemRow'
import type { PhoneAskOwner } from './MobileBotNeedsYouGroup'

/** The row's title: Home Chat as the Chats tab names it, else the chat's, worker's or item's own. */
function askRowTitle(ask: PhoneAsk, t: Translate): string {
  return ask.open && 'chat' in ask.open && ask.open.chat.origin === 'home'
    ? t('bots.chats.home', 'Home Chat')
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

const NEED_GLYPH = { size: 17, strokeWidth: 2.1 } as const

/** One ask; a chat's says the question it waits on without stopping, as its host publishes it,
 *  with Skip to settle it here. */
export function AskRow({
  ask,
  owner,
  now,
  client,
  disabled,
  onOpen,
  onSkipFailed,
  answer
}: {
  ask: PhoneAsk
  owner: PhoneAskOwner | undefined
  now: number
  client: RpcClient | null
  disabled: boolean
  onOpen: () => void
  onSkipFailed: (message: string) => void
  answer: NeedsYouAnswer
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const hostSupport = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []),
    [capabilities]
  )
  const sessionId = ask.open && 'chat' in ask.open ? chatSessionId(ask.open.chat) : null
  const { asyncQuestionSkip } = useMobileStructuredAsyncQuestions(
    { client, sessionId, enabled: sessionId !== null, hostSupport, agent: null },
    null
  )
  // A prompt the turn stopped for is the one it waits on, as on the desktop; Skip is for the others.
  const asked = ask.approval || ask.question ? undefined : asyncQuestionSkip?.awaiting
  const save = asyncQuestionSkip?.save
  const title = askRowTitle(ask, t)
  const line = askLine(ask, t, ask.question ?? asked?.text)
  const answers = askAnswers(ask, sessionId, {
    title: askTitle(ask, title),
    client,
    disabled,
    answer,
    onOpen
  })
  const row = (
    <ListRow
      title={title}
      emphasis="content"
      titlePrefix={ask.number === null ? undefined : formatBotItemNumber(ask.number)}
      subtitle={owner ? undefined : line}
      subtitleLines={answers ? 3 : 1}
      detail={owner ? <MobileBotItemOwnerLine owner={owner} line={line} /> : undefined}
      leading={
        ask.approval ? (
          <Shield {...NEED_GLYPH} color={colors.agentQuestion} />
        ) : (
          <CircleHelp {...NEED_GLYPH} color={colors.agentQuestion} />
        )
      }
      accessory={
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
        ) : ask.at !== null ? (
          <MobileBotRowAge at={ask.at} now={now} />
        ) : undefined
      }
      disabled={disabled || !ask.open}
      accessibilityRole="button"
      accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
        action: t('bots.needs.open', 'Open'),
        title: askTitle(ask, title)
      })}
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

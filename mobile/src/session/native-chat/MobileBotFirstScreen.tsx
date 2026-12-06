import { useContext, useMemo, useState } from 'react'
import {
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleX,
  RotateCcw,
  X
} from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  nativeChatFirstScreen,
  nativeChatFirstScreenSignIn,
  nativeChatKickoffEnded,
  nativeChatKickoffRefusal,
  type NativeChatFirstScreen
} from '../../../../src/shared/bots/bot-first-screen'
import { botSetupSteps, type BotSetupStepState } from '../../../../src/shared/bots/bot-setup-steps'
import { firstLookRows, type FirstLookRow } from '../../../../src/shared/bots/bot-first-look'
import { firstLookRowText } from '../../../../src/shared/bots/bot-first-look-words'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/view/agent-session-attention-capabilities'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { botKickoffRetry } from '../../bots/bot-sheet-operations'
import { useHostBotById } from '../../bots/host-bot-store'
import { botAgentLabel } from '../../bots/mobile-bot-sheet-copy'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { ScrollView, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useMobileStructuredSessionHostExecutionPhase } from './agent-session/use-mobile-structured-session-host-execution'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './transcript/bot-cards/mobile-bot-card-host'
import { MobileNativeChatNoticePill } from './transcript/notices/MobileNativeChatNoticePill'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitStatus } from './transcript/notices/MobileNativeChatUsageLimitStatus'
import { agentSessionSignInCommand } from '../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'

/** A new bot's Home Chat while Orca's kickoff turn runs, or after it failed without a word; null
 *  otherwise. Only from a confirmed read of a host that reports its turns (`turnJournal` null until
 *  then), so a stored copy or an older host never hides the chat. */
export function useMobileBotFirstScreen(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null,
  isWorking: boolean
): NativeChatFirstScreen | null {
  const botId = useContext(MobileNativeChatBotIdentityContext)?.botId
  return useMemo(() => {
    if (!botId || turnJournal?.latestTurn === undefined) {
      return null
    }
    const session = {
      isWorking,
      latestTurn: turnJournal.latestTurn,
      submissions: turnJournal.submissions
    }
    return nativeChatFirstScreen(
      messages,
      nativeChatKickoffEnded(session),
      nativeChatKickoffRefusal(session)
    )
  }, [botId, messages, turnJournal, isWorking])
}

function StepMark({ state }: { state: BotSetupStepState }): React.JSX.Element {
  const colors = useUiColors()
  switch (state) {
    case 'running':
      return <Spinner />
    case 'done':
      return <Icon icon={CircleCheck} size={20} color={colors.mutedForeground} />
    case 'failed':
      return <Icon icon={CircleX} size={20} color={colors.dangerText} />
    case 'pending':
      return <Icon icon={Circle} size={20} color={colors.mutedForeground} />
  }
}

function LookMark({ state }: { state: FirstLookRow['state'] }): React.JSX.Element {
  const colors = useUiColors()
  switch (state) {
    case 'done':
      return <Icon icon={Check} size={16} color={colors.mutedForeground} />
    case 'running':
      return <LoadingSpinner size={16} color={colors.mutedForeground} />
    case 'stopped':
      return <Icon icon={X} size={16} color={colors.mutedForeground} />
  }
}

/** The desktop's first screen: who the bot is, its setup step by step, Try again once a step failed,
 *  and what it finds as it first looks around. */
export function MobileBotFirstScreen({
  firstScreen
}: {
  firstScreen: NativeChatFirstScreen
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // The old grouped list takes only a style: Paper's card, a step above the chat's ground.
  const group = { backgroundColor: colors.card }
  const identity = useContext(MobileNativeChatBotIdentityContext)
  const bot = useHostBotById(identity?.botId ?? '')
  const client = useMobileBotCardHost()?.client ?? null
  const notices = useContext(MobileNativeChatNoticeContext)
  const statusFeed = useRouteCapability(AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY)
  const agentReady =
    useMobileStructuredSessionHostExecutionPhase({
      client,
      sessionId: identity?.sessionId ?? null,
      enabled: statusFeed
    }) === 'ready'
  const failed = firstScreen.phase === 'failed'
  const rows = useMemo(() => firstLookRows(firstScreen.turn, failed), [firstScreen.turn, failed])
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  if (!identity?.botId || !bot) {
    return null
  }
  const { botId } = identity
  const agent = botAgentLabel(bot.agent)
  const { start, reply } = botSetupSteps({
    turn: firstScreen.turn,
    ended: failed,
    agentReady,
    refused: firstScreen.refused
  })
  const steps = [
    {
      id: 'create',
      step: { state: 'done' as const },
      label: t('bots.firstScreen.stepCreate', 'Create bot')
    },
    {
      id: 'start',
      step: start,
      label: t('bots.firstScreen.startAgent', 'Start {{agent}}', { agent })
    },
    { id: 'reply', step: reply, label: t('bots.firstScreen.stepReply', 'First message') }
  ]
  const providerDetail = start.providerDetail ?? reply.providerDetail
  const stepFailed = start.state === 'failed' || reply.state === 'failed'
  // A sign-in the failure owes, as the transcript's own failure row offers it: in a host terminal.
  const owed = nativeChatFirstScreenSignIn(firstScreen)
  // Its usage limit keeps the transcript row's own recovery: the reset, Switch account, Continue.
  const failureBlock = firstScreen.turn
    .flatMap((message) => message.blocks)
    .findLast((block) => block.type === 'text' && block.failure !== undefined)
  const runInTerminal = notices.onRunInTerminal
  const signInCommand =
    owed && runInTerminal
      ? agentSessionSignInCommand(notices.agentName, { account: owed.account, remote: true })
      : null
  const tryAgain = () => {
    if (!client) {
      return
    }
    setAsking(true)
    setRetryError(null)
    void botKickoffRetry
      .request(client, { botId })
      .then((outcome) => botKickoffRetry.interpret(outcome))
      .catch(() => {
        triggerError()
        setRetryError(t('bots.firstScreen.retryFailed', 'Could not try again. Try in a moment.'))
      })
      .finally(() => setAsking(false))
  }
  const reading = rows.some((row) => row.state === 'running')
  return (
    <ScrollView className="flex-1" contentContainerClassName="px-4 pb-6">
      <View className="items-center gap-1 pt-6">
        <MobileBotAvatar avatar={identity.avatar} size={80} />
        <Text variant="title" className="mt-2">
          {bot.name}
        </Text>
        <Text variant="subhead" tone="muted" className="text-center">
          {t('bots.firstScreen.subtitle', 'Your new bot · runs your {{agent}}', { agent })}
        </Text>
      </View>
      <SectionHeader title={t('bots.firstScreen.setup', 'Setup')} />
      <ListGroup separatorInset={LIST_LEADING_INSET} style={group}>
        {steps.map(({ id, step, label }) => (
          <ListRow
            key={id}
            title={label}
            {...(step.detail ? { subtitle: step.detail, subtitleLines: 3 } : {})}
            leading={<StepMark state={step.state} />}
            destructive={step.state === 'failed'}
            disabled={step.state === 'pending'}
          />
        ))}
        {providerDetail ? (
          <ListRow
            title={t('common.details', 'Details')}
            leading={steps.length > 0 ? null : undefined}
            accessory={
              <DisclosureChevron expanded={detailsOpen} collapsedDeg={0} expandedDeg={90}>
                <Icon icon={ChevronRight} size={20} color={colors.faintForeground} />
              </DisclosureChevron>
            }
            detail={
              detailsOpen ? (
                <Text selectable variant="mono" tone="muted" className="mt-1">
                  {providerDetail}
                </Text>
              ) : undefined
            }
            accessibilityRole="button"
            onPress={() => setDetailsOpen(!detailsOpen)}
          />
        ) : null}
        {stepFailed ? (
          <ListRow
            title={t('bots.firstScreen.failed', 'Couldn’t finish setting up')}
            wrapTitle
            {...(retryError ? { subtitle: retryError } : {})}
            detail={
              failureBlock?.type === 'text' ? (
                <MobileNativeChatUsageLimitStatus notice={failureBlock} fontScale={1} />
              ) : undefined
            }
            accessory={
              <View className="flex-row gap-2">
                {signInCommand && runInTerminal ? (
                  <MobileNativeChatNoticePill
                    label={t('chat.notice.signIn', 'Sign in')}
                    accessibilityHint={t(
                      'chat.notice.signInHint',
                      'Opens a terminal on the computer running this chat'
                    )}
                    primary
                    onPress={() => runInTerminal(signInCommand)}
                  />
                ) : null}
                <MobileNativeChatNoticePill
                  label={t('bots.firstScreen.tryAgain', 'Try again')}
                  Icon={RotateCcw}
                  disabled={asking || !client}
                  onPress={tryAgain}
                />
              </View>
            }
          />
        ) : null}
      </ListGroup>
      {rows.length > 0 ? (
        <>
          <SectionHeader
            title={
              reading || !failed
                ? t('bots.firstScreen.reading', 'Getting to know your setup…')
                : t('bots.firstScreen.read', 'Getting to know your setup')
            }
          />
          <ListGroup separatorInset={LIST_LEADING_INSET} style={group}>
            {rows.map((row) => (
              <ListRow
                key={row.area}
                title={firstLookRowText(row, t)}
                leading={<LookMark state={row.state} />}
              />
            ))}
          </ListGroup>
        </>
      ) : null}
    </ScrollView>
  )
}

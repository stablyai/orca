import { useContext, useMemo, useState } from 'react'
import { Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native'
import { Check, ChevronRight, X } from 'lucide-react-native'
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
import { pressedStyle, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useMobileStructuredSessionHostExecutionPhase } from './agent-session/use-mobile-structured-session-host-execution'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './transcript/bot-cards/mobile-bot-card-host'
import { CHAT_CARD_ICON, CHAT_CARD_INSET } from './transcript/kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard } from './transcript/kit/MobileNativeChatCard'
import {
  MobileBotCardSteps,
  type MobileBotCardStepState
} from './transcript/bot-cards/MobileBotCardParts'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitCard } from './transcript/notices/MobileNativeChatUsageLimitStatus'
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

function stepState(state: BotSetupStepState): MobileBotCardStepState {
  return state === 'done' || state === 'failed' ? state : state === 'pending' ? 'todo' : 'current'
}

function LookMark({ state }: { state: FirstLookRow['state'] }): React.JSX.Element {
  const colors = useMobileColors()
  switch (state) {
    case 'done':
      return <Check size={15} color={colors.textMuted} strokeWidth={2.2} />
    case 'running':
      return <LoadingSpinner size={15} color={colors.textMuted} />
    case 'stopped':
      return <X size={15} color={colors.textMuted} strokeWidth={2.2} />
  }
}

/** The desktop's first screen as a setup card: the bot's face, its setup step by step, a failure inline
 *  with Sign in or Try again, and what it finds as it first looks around. */
export function MobileBotFirstScreen({
  firstScreen,
  pad = null
}: {
  firstScreen: NativeChatFirstScreen
  /** Keeps the first screen clear of the Duo column, same inset as the transcript. */
  pad?: ViewStyle | null
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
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
    <View style={[styles.frame, pad]}>
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        <MobileNativeChatCard
          icon={<MobileBotAvatar avatar={identity.avatar} size={CHAT_CARD_ICON} />}
          title={t('bots.firstScreen.settingUp', 'Setting up {{name}}', { name: bot.name })}
          text={stepFailed ? null : t('bots.firstScreen.fewMoments', 'This takes a few moments.')}
          problem={stepFailed && retryError ? { tone: 'red', text: retryError } : null}
          later={null}
          actions={
            stepFailed
              ? [
                  signInCommand && runInTerminal
                    ? {
                        label: t('chat.notice.signIn', 'Sign in'),
                        accessibilityHint: t(
                          'chat.notice.signInHint',
                          'Opens a terminal on the computer running this chat'
                        ),
                        onPress: () => runInTerminal(signInCommand)
                      }
                    : null,
                  {
                    label: t('bots.firstScreen.tryAgain', 'Try again'),
                    pending: asking,
                    disabled: !client,
                    onPress: tryAgain
                  }
                ]
              : []
          }
          fontScale={1}
        >
          <View style={styles.steps}>
            <MobileBotCardSteps
              steps={steps.map(({ id, step, label }) => ({
                key: id,
                label,
                state: stepState(step.state),
                note:
                  step.detail ??
                  (step.state === 'failed'
                    ? t('bots.firstScreen.failed', 'Couldn’t finish setting up')
                    : null)
              }))}
              fontScale={1}
            />
          </View>
        </MobileNativeChatCard>
        {stepFailed && failureBlock?.type === 'text' ? (
          <MobileNativeChatUsageLimitCard notice={failureBlock} fontScale={1} />
        ) : null}
        {providerDetail ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: detailsOpen }}
            onPress={() => setDetailsOpen(!detailsOpen)}
            style={({ pressed }) => [styles.details, pressed && pressedStyle]}
          >
            <Text style={styles.detailsLabel}>{t('common.details', 'Details')}</Text>
            <DisclosureChevron expanded={detailsOpen} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={14} color={colors.textMuted} strokeWidth={2.2} />
            </DisclosureChevron>
          </Pressable>
        ) : null}
        {providerDetail && detailsOpen ? (
          <Text selectable style={styles.providerDetail}>
            {providerDetail}
          </Text>
        ) : null}
        {rows.length > 0 ? (
          <>
            <SectionHeader
              title={
                reading || !failed
                  ? t('bots.firstScreen.reading', 'Getting to know your setup…')
                  : t('bots.firstScreen.read', 'Getting to know your setup')
              }
            />
            <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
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
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: { flex: 1, position: 'relative' },
  root: { flex: 1 },
  // On the chat's own background, not a sheet's, so a step above it in both themes.
  group: { backgroundColor: colors.bgRaised },
  content: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.md
  },
  steps: { marginTop: spacing.sm, marginBottom: spacing.xs, paddingHorizontal: CHAT_CARD_INSET },
  details: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    minHeight: 44
  },
  detailsLabel: { fontSize: typography.metaSize, fontWeight: '600', color: colors.textSecondary },
  providerDetail: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textSecondary
  }
}))

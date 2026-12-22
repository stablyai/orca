import { useContext, useMemo, useState } from 'react'
import { Pressable, ScrollView, Text } from 'react-native'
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
import { BOT_CARD_AVATAR_SIZE, MobileBotCardFrame } from './transcript/bot-cards/MobileBotCardFrame'
import {
  MobileBotCardBlocker,
  MobileBotCardFooter,
  MobileBotCardSteps,
  type MobileBotCardStepState
} from './transcript/bot-cards/MobileBotCardParts'
import { botCardStepChip } from './transcript/bot-cards/mobile-google-setup-copy'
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
  return state === 'done' ? 'done' : state === 'pending' ? 'todo' : 'current'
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
  firstScreen
}: {
  firstScreen: NativeChatFirstScreen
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
  const failedStep = steps.find(({ step }) => step.state === 'failed')
  const open = steps.findIndex(({ step }) => step.state !== 'done')
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <MobileBotCardFrame
        tile={<MobileBotAvatar avatar={identity.avatar} size={BOT_CARD_AVATAR_SIZE} />}
        title={t('bots.firstScreen.settingUp', 'Setting up {{name}}', { name: bot.name })}
        why={t('bots.firstScreen.runs', 'Runs your {{agent}}', { agent })}
        step={open === -1 ? null : botCardStepChip(t, open + 1, steps.length)}
        footer={
          stepFailed ? (
            <MobileBotCardFooter
              actions={[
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
              ]}
              fontScale={1}
            />
          ) : null
        }
        fontScale={1}
      >
        <MobileBotCardSteps
          steps={steps.map(({ id, step, label }, index) => ({
            key: id,
            n: index + 1,
            label,
            state: stepState(step.state),
            // A failed step's words are the blocker line under the list.
            note: step.state === 'failed' ? null : step.detail
          }))}
          fontScale={1}
        />
        {stepFailed ? (
          <MobileBotCardBlocker
            tone="red"
            text={
              failedStep?.step.detail ?? t('bots.firstScreen.failed', 'Couldn’t finish setting up')
            }
            fontScale={1}
          />
        ) : null}
        {stepFailed && retryError ? (
          <MobileBotCardBlocker tone="red" text={retryError} fontScale={1} />
        ) : null}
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
      </MobileBotCardFrame>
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
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  // On the chat's own background, not a sheet's, so a step above it in both themes.
  group: { backgroundColor: colors.bgRaised },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.xl },
  details: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, alignSelf: 'flex-start' },
  detailsLabel: { fontSize: typography.metaSize, fontWeight: '600', color: colors.textSecondary },
  providerDetail: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textSecondary
  }
}))

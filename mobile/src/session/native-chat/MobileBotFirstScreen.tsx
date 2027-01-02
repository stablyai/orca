import { useContext, useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  nativeChatFirstScreen,
  nativeChatFirstScreenSignIn,
  nativeChatKickoffEnded,
  nativeChatKickoffRefusal,
  type NativeChatFirstScreen
} from '#shared/bots/create/bot-first-screen'
import { botSetupStatus } from '#shared/bots/create/bot-setup-status'
import { botSetupLine } from '#shared/bots/look-around/bot-first-look-words'
import { firstLookRows } from '#shared/bots/look-around/bot-first-look'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '#shared/agent-session/view/agent-session-attention-capabilities'
import { BOT_HERO_FACE, MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { botKickoffRetry } from '../../bots/core/bot-sheet-operations'
import { useHostBotById } from '../../bots/core/host-bot-store'
import { botAgentLabel } from '../../bots/core/mobile-bot-sheet-copy'
import { MobileStateButton, MobileStateDetails } from '../../components/feedback/MobileStateView'
import { ShimmerText } from '../../components/text/ShimmerText'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useMobileStructuredSessionHostExecutionPhase } from './agent-session/use-mobile-structured-session-host-execution'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './transcript/bot-cards/mobile-bot-card-host'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitCard } from './transcript/notices/MobileNativeChatUsageLimitStatus'
import { agentSessionSignInCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'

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

/** The desktop's first screen: the bot's face, its name and one line for what it does now; a failure
 *  says why, with Sign in or Try again. */
export function MobileBotFirstScreen({
  firstScreen
}: {
  firstScreen: NativeChatFirstScreen
}): React.JSX.Element | null {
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
  const [asking, setAsking] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  if (!identity?.botId || !bot) {
    return null
  }
  const { botId } = identity
  const status = botSetupStatus({
    turn: firstScreen.turn,
    ended: failed,
    agentReady,
    refused: firstScreen.refused
  })
  const line = botSetupLine(status, rows, botAgentLabel(bot.agent), t)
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
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <MobileBotAvatar avatar={identity.avatar} size={BOT_HERO_FACE} />
      <Text style={styles.name}>{bot.name}</Text>
      <View accessibilityLiveRegion="polite" aria-live="polite" style={styles.lineBox}>
        {failed ? (
          <Text style={[styles.line, styles.failed]}>{line}</Text>
        ) : (
          <ShimmerText style={styles.line}>{line}</ShimmerText>
        )}
      </View>
      {failed ? (
        <>
          {(retryError ?? status.detail) ? (
            <Text style={styles.line}>{retryError ?? status.detail}</Text>
          ) : null}
          {failureBlock?.type === 'text' ? (
            <MobileNativeChatUsageLimitCard notice={failureBlock} fontScale={1} />
          ) : null}
          {status.providerDetail ? <MobileStateDetails details={status.providerDetail} /> : null}
          {signInCommand && runInTerminal ? (
            <MobileStateButton
              label={t('chat.notice.signIn', 'Sign in')}
              accessibilityHint={t(
                'chat.notice.signInHint',
                'Opens a terminal on the computer running this chat'
              )}
              onPress={() => runInTerminal(signInCommand)}
            />
          ) : null}
          <MobileStateButton
            label={t('bots.firstScreen.tryAgain', 'Try again')}
            disabled={!client || asking}
            onPress={tryAgain}
          />
        </>
      ) : null}
    </ScrollView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.sm
  },
  name: {
    ...type.emptyTitle,
    marginTop: spacing.xs,
    color: colors.textPrimary,
    textAlign: 'center'
  },
  lineBox: { maxWidth: '100%' },
  line: { ...type.emptyBody, color: colors.textSecondary, textAlign: 'center' },
  failed: { color: colors.statusRed }
}))

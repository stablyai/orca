import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, ScrollView, Text, View, type TextStyle } from 'react-native'
import type { NativeChatMessage, NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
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
import { firstLookArea } from '#shared/bots/look-around/bot-first-look'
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
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useMobileStructuredSessionHostExecutionPhase } from './agent-session/use-mobile-structured-session-host-execution'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from './transcript/bot-cards/mobile-bot-card-host'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitCard } from './transcript/notices/MobileNativeChatUsageLimitStatus'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetails } from '#shared/agent-session/failures/agent-session-start-problem-words'
import type { Translate } from '../../i18n/mobile-i18n'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import { mobileAgentSessionFailureSay } from './agent-session/agent-session-failure-copy'
import { antigravityVerificationAction } from './transcript/notices/antigravity-verification-action'
import { nativeChatHostDetailText } from './transcript/notices/native-chat-host-detail-text'
import { noticeLineText } from './transcript/notices/native-chat-notice-line-text'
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
  firstScreen,
  startFailure
}: {
  firstScreen: NativeChatFirstScreen
  /** The failed start the composer would say; the screen says it in its place. */
  startFailure: NativeChatMessage | null
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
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
  const area = useMemo(() => firstLookArea(firstScreen.turn), [firstScreen.turn])
  const [asking, setAsking] = useState(false)
  const [retryFailedFor, setRetryFailedFor] = useState<string | null>(null)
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
  const line = botSetupLine(status, area, botAgentLabel(bot.agent), t)
  // A sign-in the failure owes, as the transcript's own failure row offers it: in a host terminal.
  const owed = nativeChatFirstScreenSignIn(firstScreen)
  const started = startFailure?.blocks.find((block) => block.type === 'text')
  const notice = started ?? status.notice ?? null
  const said: NativeChatTextBlock | null =
    notice ??
    (status.detail
      ? { type: 'text', text: status.detail, failure: firstScreen.refused?.failure }
      : null)
  const why = said ? noticeLineText(said, { ...notices, view: 'firstScreen' }, t) : undefined
  const details = notice ? noticeDetails(notice, why, t) : status.providerDetail
  // Its card names the limit itself and keeps the transcript row's own recovery.
  const limited = readWholeAgentSessionFailureFact(notice?.failure)?.kind === 'usageLimitReached'
  const runInTerminal = notices.onRunInTerminal
  const signInCommand =
    owed && runInTerminal
      ? agentSessionSignInCommand(notices.agentName, { account: owed.account, remote: true })
      : null
  const verify = notice
    ? antigravityVerificationAction(notice, 'error', notices.agentName, t)?.action
    : null
  const retryError =
    retryFailedFor === firstScreen.kickoffId
      ? t('bots.firstScreen.retryFailed', 'Could not try again. Try in a moment.')
      : ''
  const tryAgain = () => {
    if (!client) {
      return
    }
    setAsking(true)
    setRetryFailedFor(null)
    void botKickoffRetry
      .request(client, { botId })
      .then((outcome) => botKickoffRetry.interpret(outcome))
      .catch(() => {
        triggerError()
        setRetryFailedFor(firstScreen.kickoffId)
      })
      .finally(() => setAsking(false))
  }
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <MobileBotAvatar avatar={identity.avatar} size={BOT_HERO_FACE} />
      <Text style={styles.name}>{bot.name}</Text>
      <LiveWords words={failed && why ? `${line}. ${why}` : line}>
        {failed ? (
          <>
            <Text style={[styles.line, styles.failed]}>{line}</Text>
            {why && !limited ? <Text style={[styles.line, styles.reason]}>{why}</Text> : null}
          </>
        ) : (
          <ShimmerText style={styles.line} numberOfLines={0} surfaceColor={colors.chatCanvas}>
            {line}
          </ShimmerText>
        )}
      </LiveWords>
      {failed ? (
        <>
          {notice && limited ? (
            <View style={styles.card}>
              <MobileNativeChatUsageLimitCard notice={notice} fontScale={1} />
            </View>
          ) : null}
          <LiveWords words={retryError}>
            {retryError ? <Text style={[styles.line, styles.failed]}>{retryError}</Text> : null}
          </LiveWords>
          {verify ? (
            <MobileStateButton
              label={verify.label}
              accessibilityHint={verify.accessibilityHint}
              onPress={verify.onPress}
            />
          ) : null}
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
          <MobileStateDetails details={details}>
            <MobileStateButton
              label={t('bots.firstScreen.tryAgain', 'Try again')}
              disabled={!client || asking}
              onPress={tryAgain}
            />
          </MobileStateDetails>
        </>
      ) : null}
    </ScrollView>
  )
}

/** What the chat's own notice keeps behind Details. */
function noticeDetails(
  notice: NativeChatTextBlock,
  said: string | undefined,
  t: Translate
): string {
  const report = agentSessionFailureDetails(
    readWholeAgentSessionFailureFact(notice.failure),
    mobileAgentSessionFailureSay(t)
  )
  return [
    report && report.trim() !== said?.trim() ? nativeChatHostDetailText(report, t) : '',
    notice.providerFrame?.payload.head
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Words a screen reader says when they change: iOS has no live regions, so it is told. */
function LiveWords({
  words,
  children
}: {
  words: string
  children: React.ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const announce = useAccessibilityAnnouncer()
  const said = useRef(words)
  useEffect(() => {
    if (said.current === words) {
      return
    }
    said.current = words
    if (words && Platform.OS === 'ios') {
      void announce(words)
    }
  }, [words, announce])
  return (
    <View
      accessibilityLiveRegion="polite"
      aria-live="polite"
      style={[styles.lineBox, words === '' && styles.silent]}
    >
      {children}
    </View>
  )
}

// The page breaks lines evenly; native has no such setting.
const EVEN_LINES: TextStyle | null =
  Platform.OS === 'web'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes this through as CSS; guarded by Platform.OS === 'web'.
      ({ textWrap: 'balance' } as unknown as TextStyle)
    : null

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
  card: { alignSelf: 'stretch' },
  lineBox: { maxWidth: '100%', alignItems: 'center', gap: spacing.sm },
  // Takes back the gap an empty line would leave.
  silent: { marginTop: -spacing.sm },
  line: {
    ...type.emptyBody,
    ...EVEN_LINES,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  reason: { maxWidth: 280 },
  failed: { color: colors.statusRed }
}))

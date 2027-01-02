import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, ChevronRight, Copy, RotateCcw } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { botTarget } from '@/lib/bot-hosts'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { firstLookArea } from '#shared/bots/look-around/bot-first-look'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { botSetupLine } from '#shared/bots/look-around/bot-first-look-words'
import { botSetupStatus } from '#shared/bots/create/bot-setup-status'
import {
  nativeChatFirstScreenSignIn,
  type NativeChatFirstScreen
} from '#shared/bots/create/bot-first-screen'
import { useNativeChatHostSetupView } from '@/components/native-chat/host-access/native-chat-host-setup'
import {
  nativeChatSignInNoticeView,
  type NativeChatSignInNoticeView
} from '@/components/native-chat/host-access/native-chat-sign-in-notice'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { BotAvatar } from '../avatars/BotAvatar'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import { NativeChatDetailsBody } from '@/components/native-chat/messages/diagnostics/NativeChatProviderDetails'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { useStructuredAgentSessionHostExecutionPhase } from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import { NativeChatLiveSweep } from '@/components/native-chat/conversation/turns/NativeChatLiveClock'
import { useNativeChatNoticeAuthRecovery } from '@/components/native-chat/antigravity-auth/NativeChatAntigravityAuthRecovery'
import { NativeChatInstallStrip } from '@/components/native-chat/host-access/NativeChatInstallStrip'
import { NativeChatSignInStrip } from '@/components/native-chat/host-access/NativeChatSignInStrip'
import { useBotSetupInstall } from './BotSetupInstall'
import { useBotSignInWhere } from '../hosts/bot-sign-in-where'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { nativeChatFailureNoticeText } from '@/components/native-chat/messages/notices/native-chat-failure-notice-text'

async function tryAgain(bot: Bot): Promise<void> {
  try {
    await callRuntimeRpc(botTarget(bot), 'bots.kickoff.retry', { botId: bot.id })
  } catch (error) {
    console.error('Failed to retry a bot kickoff:', error)
    toast.error(translate('bots.firstScreen.retryFailed', 'Could not try again. Try in a moment.'))
  }
}

function RetryIcon(): React.JSX.Element {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 200)
    return () => window.clearTimeout(timer)
  }, [])
  return slow ? <LoadingSpinner className="size-3.5" /> : <RotateCcw className="size-3.5" />
}

/** Short even lines. Chromium balances six at most; pretty still keeps a last word from hanging alone. */
const reasonClass = (reason: string): string =>
  cn(
    'max-w-64 text-sm text-chat-foreground-faint [overflow-wrap:anywhere]',
    reason.length > 150 ? 'text-pretty' : 'text-balance'
  )

const actionClass = 'h-auto min-h-7 max-w-full whitespace-normal [overflow-wrap:anywhere]'
// Beside Try again there is no room for it in a narrow pane.
const mainActionClass = cn(actionClass, '@max-[17rem]/actions:w-full')

function TryAgain({
  bot,
  commandSetting,
  signIn,
  signInWhere,
  detail
}: {
  bot: Bot
  detail: string | undefined
  /** The agent's Command setting is why it failed, so its fix is one press away. */
  commandSetting: boolean
  signIn: NativeChatSignInNoticeView | null
  /** The computer the agent isn't signed in on, when that is why it failed. */
  signInWhere: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const [asked, setAsked] = useState(false)
  const settingsAction = openAgentSettingsAction(botTarget(bot), t)
  const button = signIn?.button ?? null
  const hint = signIn?.steps ?? signInWhere
  return (
    <>
      {hint ? <p className={reasonClass(hint)}>{hint}</p> : null}
      <SetupFailureActions detail={detail}>
        <Button
          variant="ghost"
          size="sm"
          className={actionClass}
          aria-busy={asked}
          disabled={asked || button?.busy}
          onClick={() => {
            setAsked(true)
            void tryAgain(bot).finally(() => setAsked(false))
          }}
        >
          {asked ? <RetryIcon /> : <RotateCcw className="size-3.5" />}
          {t('bots.firstScreen.tryAgain', 'Try again')}
        </Button>
        {commandSetting ? (
          <Button size="sm" className={mainActionClass} onClick={settingsAction.onClick}>
            {settingsAction.label}
          </Button>
        ) : null}
        {button ? (
          <Button
            size="sm"
            className={mainActionClass}
            disabled={button.busy || asked}
            aria-description={button.description}
            onClick={button.onClick}
          >
            {button.label}
          </Button>
        ) : null}
      </SetupFailureActions>
    </>
  )
}

/** The screen's actions, then Details, in one row. Opened, it hangs under the row, so nothing moves. */
function SetupFailureActions({
  detail,
  children
}: {
  detail: string | undefined
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className="@container/actions relative w-full">
      <div className="flex flex-wrap items-center justify-center gap-x-1 gap-y-2">
        {children}
        {detail ? (
          <Button
            variant="ghost-muted"
            size="sm"
            className={actionClass}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('components.native-chat.notices.details', 'Details')}
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 transition-transform motion-reduce:transition-none',
                open && 'rotate-90'
              )}
            />
          </Button>
        ) : null}
      </div>
      {detail && open ? <SetupFailureDetails detail={detail} /> : null}
    </div>
  )
}

const showWhole = (element: HTMLElement | null): void =>
  element?.scrollIntoView({ block: 'nearest' })

function SetupFailureDetails({ detail }: { detail: string }): React.JSX.Element {
  const t = useTranslate()
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(detail)
  return (
    <div ref={showWhole} className="absolute inset-x-0 top-full pt-2 text-left">
      <NativeChatDetailsBody className="[overflow-wrap:anywhere]">{detail}</NativeChatDetailsBody>
      {canCopy ? (
        <div className="mt-1 flex justify-end">
          <Button size="xs" variant="ghost-muted" onClick={() => void copyText()}>
            {status === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
            {status === 'copied'
              ? t('bots.firstScreen.copied', 'Copied')
              : status === 'failed'
                ? t('bots.firstScreen.copyFailed', 'Copy failed')
                : t('bots.firstScreen.copyDetails', 'Copy details')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function SignInHelp({
  failure
}: {
  failure: NonNullable<NativeChatComposerNotice['failure']>
}): React.JSX.Element | null {
  const help = useNativeChatNoticeAuthRecovery(failure)
  return help ? (
    <div className="flex flex-wrap items-center justify-center gap-1.5 text-sm text-chat-foreground-faint">
      {help.offer ? <span>{help.offer}</span> : null}
      {help.actions}
    </div>
  ) : null
}

/** What a failed setup offers: its details, and the one thing that gets it going again. */
function SetupFailure({
  bot,
  agent,
  firstScreen,
  detail,
  recovery,
  install,
  signIn
}: {
  bot: Bot
  /** Its agent by the name its own computer gives it. */
  agent: string
  firstScreen: NativeChatFirstScreen
  /** The agent's own words, behind Details. */
  detail: string | undefined
  /** The failure its agent's own sign-in help is about. */
  recovery: NativeChatComposerNotice['failure']
} & ReturnType<typeof useBotSetupInstall>): React.JSX.Element {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const owed = nativeChatFirstScreenSignIn(firstScreen)
  const signInWhere = useBotSignInWhere(bot.hostId, agent, owed !== null)
  return (
    <>
      {recovery && !install && !signIn ? <SignInHelp failure={recovery} /> : null}
      {install || signIn ? (
        <>
          <div className="w-full text-left">
            {install ? (
              <NativeChatInstallStrip slot={install} agentLabel={agent} />
            ) : signIn ? (
              <NativeChatSignInStrip state={signIn} agentLabel={agent} />
            ) : null}
          </div>
          {detail ? <SetupFailureActions detail={detail} /> : null}
        </>
      ) : (
        <TryAgain
          bot={bot}
          detail={detail}
          commandSetting={firstScreen.refused?.kind === 'agentCommandNotRunnable'}
          signIn={
            owed
              ? nativeChatSignInNoticeView(
                  { kind: 'notSignedIn', agent: bot.agent, account: owed.account, setup },
                  t
                )
              : null
          }
          signInWhere={signInWhere}
        />
      )}
    </>
  )
}

/** A new bot's Home while its first turn runs: who it is, and one line for what it does now. */
export function BotFirstScreen(props: {
  firstScreen: NativeChatFirstScreen
  /** The failed start as the composer words it; the screen says it in its place. */
  startFailure: NativeChatComposerNotice | null
  isVisible: boolean
}): React.JSX.Element | null {
  const bot = useBotForChat(useNativeChatVisualOwner())
  return bot ? <NewBot bot={bot} {...props} /> : null
}

function NewBot({
  bot,
  firstScreen,
  startFailure,
  isVisible
}: { bot: Bot } & React.ComponentProps<typeof BotFirstScreen>): React.JSX.Element {
  const t = useTranslate()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const agent = recomputeOn([revision, statuses], () =>
    botAgentLabel(bot.agent, bot.hostId, statuses)
  )
  const failed = firstScreen.phase === 'failed'
  const area = useMemo(() => firstLookArea(firstScreen.turn), [firstScreen.turn])
  const agentReady =
    useStructuredAgentSessionHostExecutionPhase(bot.chatSessionId ?? '', botTarget(bot)) === 'ready'
  const status = botSetupStatus({
    turn: firstScreen.turn,
    ended: failed,
    agentReady,
    refused: firstScreen.refused
  })
  const retry = useCallback(() => void tryAgain(bot), [bot])
  const needs = useBotSetupInstall(bot, isVisible && failed, retry)
  const kind = firstScreen.refused?.kind ?? status.notice?.failure?.kind
  // The row that fixes it already shows this reason, but no other one; a screen reader still hears it.
  const saidByRow =
    (needs.install !== null && kind === 'cliMissing') ||
    (needs.signIn !== null && kind === 'notSignedIn')
  const hostLabel = useBotComputerLabel(bot.hostId)
  const why = startFailure
    ? startFailure.text
    : status.detail &&
      nativeChatFailureNoticeText({
        text: status.detail,
        failure: firstScreen.refused?.failure ?? status.notice?.failure,
        agentName: agent,
        view: 'firstScreen',
        hostLabel,
        remoteHost: bot.hostId !== LOCAL_EXECUTION_HOST_ID || isPairedWebClientWindow(),
        t
      })
  const line = botSetupLine(status, area, agent, t)
  return (
    <div className="scrollbar-sleek absolute inset-0 flex flex-col items-center justify-center-safe overflow-y-auto px-4 py-5">
      <div className="flex w-96 max-w-full shrink-0 flex-col items-center gap-2 text-center">
        <BotAvatar bot={bot} size="large" className="size-14 rounded-2xl text-3xl" />
        <h2 className="max-w-full text-xl font-semibold text-balance text-chat-foreground-strong [overflow-wrap:anywhere]">
          {bot.name}
        </h2>
        <div
          role="status"
          aria-atomic
          className="flex max-w-full flex-col items-center gap-2 text-sm [overflow-wrap:anywhere]"
        >
          <p className={cn('relative', failed ? 'text-destructive' : 'text-muted-foreground')}>
            {line}
            {failed ? null : <NativeChatLiveSweep words={line} />}
          </p>
          {failed && why ? <p className={saidByRow ? 'sr-only' : reasonClass(why)}>{why}</p> : null}
        </div>
        {failed ? (
          <SetupFailure
            bot={bot}
            agent={agent}
            firstScreen={firstScreen}
            detail={startFailure ? startFailure.details : status.providerDetail}
            recovery={
              startFailure?.failure ??
              (status.notice && { block: status.notice, agentName: bot.agent })
            }
            {...needs}
          />
        ) : null}
      </div>
    </div>
  )
}

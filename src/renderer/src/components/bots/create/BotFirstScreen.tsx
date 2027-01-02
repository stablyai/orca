import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Copy, RotateCcw, X } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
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
import { firstLookRows, type FirstLookRow } from '#shared/bots/look-around/bot-first-look'
import { firstLookRowText } from '#shared/bots/look-around/bot-first-look-words'
import type { Bot } from '#shared/bot-types'
import { botSetupSteps } from '#shared/bots/create/bot-setup-steps'
import {
  nativeChatFirstScreenSignIn,
  type NativeChatFirstScreen
} from '#shared/bots/create/bot-first-screen'
import { useNativeChatHostSetupView } from '../../native-chat/host-access/native-chat-host-setup'
import {
  nativeChatSignInNoticeView,
  type NativeChatSignInNoticeView
} from '../../native-chat/host-access/native-chat-sign-in-notice'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { BotAvatar } from '../avatars/BotAvatar'
import { StepIcon } from '../../worktree-creation/WorktreeSetupSteps'
import { NativeChatDetailsDisclosure } from '../../native-chat/messages/diagnostics/NativeChatProviderDetails'
import { openAgentSettingsAction } from '../../settings/navigation/open-agent-settings'
import { useStructuredAgentSessionHostExecutionPhase } from '../../native-chat/session/status/structured-agent-session-status-hooks'
import { NativeChatInstallStrip } from '../../native-chat/host-access/NativeChatInstallStrip'
import { NativeChatSignInStrip } from '../../native-chat/host-access/NativeChatSignInStrip'
import { useBotSetupInstall } from './BotSetupInstall'
import { useBotSignInWhere } from '../hosts/bot-sign-in-where'

function RowMark({ state }: { state: FirstLookRow['state'] }): React.JSX.Element {
  switch (state) {
    case 'done':
      return <Check className="size-3.5" />
    case 'running':
      return <AgentWorkingSpinner size={14} classic={<LoadingSpinner className="size-3.5" />} />
    case 'stopped':
      return <X className="size-3.5" />
  }
}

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

const actionClass =
  'h-auto min-h-7 max-w-full whitespace-normal [overflow-wrap:anywhere] @max-[17rem]/actions:w-full'

function TryAgain({
  bot,
  commandSetting,
  signIn,
  signInWhere
}: {
  bot: Bot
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
    <div className="@container/actions mt-1 flex flex-col gap-2 border-t border-border pt-2">
      {hint ? (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{hint}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant={button || commandSetting ? 'outline' : 'default'}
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
          <Button size="sm" className={actionClass} onClick={settingsAction.onClick}>
            {settingsAction.label}
          </Button>
        ) : null}
        {button ? (
          <Button
            size="sm"
            className={actionClass}
            disabled={button.busy || asked}
            aria-description={button.description}
            onClick={button.onClick}
          >
            {button.label}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function SetupFailureDetails({ detail }: { detail: string }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(detail)
  return (
    <div className="ml-3.5">
      <NativeChatDetailsDisclosure
        open={open}
        onOpenChange={setOpen}
        summaryClassName="font-sans"
        bodyClassName="[overflow-wrap:anywhere]"
        summary={t('components.native-chat.notices.details', 'Details')}
      >
        {detail}
      </NativeChatDetailsDisclosure>
      {open && canCopy ? (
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

/** Its setup after it exists, step by step from its first turn's own rows: its agent starting, then
 *  its first message, each with the agent's latest retry or failure line and, once failed, Try again. */
function BotSetupSteps({
  bot,
  firstScreen,
  isVisible
}: {
  bot: Bot
  firstScreen: NativeChatFirstScreen
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const agentReady =
    useStructuredAgentSessionHostExecutionPhase(bot.chatSessionId ?? '', botTarget(bot)) === 'ready'
  const { start, reply } = botSetupSteps({
    turn: firstScreen.turn,
    ended: firstScreen.phase === 'failed',
    agentReady,
    refused: firstScreen.refused
  })
  const agent = recomputeOn([revision, statuses], () =>
    botAgentLabel(bot.agent, bot.hostId, statuses)
  )
  const steps = [
    {
      id: 'create',
      step: { state: 'done' as const },
      label: t('bots.firstScreen.stepCreate', 'Create bot')
    },
    {
      id: 'start',
      step: start,
      label: t(
        'auto.components.worktree.creation.WorktreeSetupSteps.startAgent',
        'Start {{agent}}',
        {
          agent
        }
      )
    },
    { id: 'reply', step: reply, label: t('bots.firstScreen.stepReply', 'First message') }
  ]
  const failed = start.state === 'failed' || reply.state === 'failed'
  const retry = useCallback(() => void tryAgain(bot), [bot])
  const { install, signIn } = useBotSetupInstall(bot, failed && isVisible, retry)
  const setup = useNativeChatHostSetupView()
  const owed = nativeChatFirstScreenSignIn(firstScreen)
  const signInWhere = useBotSignInWhere(bot.hostId, agent, owed !== null)
  const signInView =
    owed && !install && !signIn
      ? nativeChatSignInNoticeView(
          { kind: 'notSignedIn', agent: bot.agent, account: owed.account, setup },
          t
        )
      : null
  return (
    <div className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground">
      <ol className="flex flex-col" aria-live="polite">
        {steps.map(({ id, step, label }) => (
          <li key={id} className="flex flex-col gap-0.5 py-1">
            <div className="flex items-center gap-2">
              {step.state === 'running' ? (
                <span className="inline-flex text-muted-foreground">
                  <LoadingSpinner className="size-3.5" />
                </span>
              ) : (
                <StepIcon state={step.state} />
              )}
              <span
                className={cn(
                  'min-w-0 flex-1 [overflow-wrap:anywhere]',
                  step.state === 'pending' && 'text-muted-foreground',
                  step.state === 'failed' && 'text-destructive'
                )}
              >
                {label}
              </span>
            </div>
            {/* Install says what is missing; the host's sentence points at a chat this card covers. */}
            {step.detail && !((install || signIn) && id === 'start') ? (
              <p className="ml-5.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {step.detail}
              </p>
            ) : null}
            {step.providerDetail ? <SetupFailureDetails detail={step.providerDetail} /> : null}
          </li>
        ))}
      </ol>
      {install || signIn ? (
        <div className="mt-1 border-t border-border pt-2 pb-1">
          {install ? (
            <NativeChatInstallStrip slot={install} agentLabel={agent} />
          ) : signIn ? (
            <NativeChatSignInStrip state={signIn} agentLabel={agent} />
          ) : null}
        </div>
      ) : failed ? (
        <TryAgain
          bot={bot}
          commandSetting={firstScreen.refused?.kind === 'agentCommandNotRunnable'}
          signIn={signInView}
          signInWhere={signInWhere}
        />
      ) : null}
    </div>
  )
}

/** A new bot's Home while its first turn runs: who it is, its setup, and what it finds as it reads. */
export function BotFirstScreen({
  firstScreen,
  isVisible
}: {
  firstScreen: NativeChatFirstScreen
  isVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const bot = useBotForChat(useNativeChatVisualOwner())
  const { revision, statuses } = useHostAgentCatalogRevision(bot?.hostId)
  const failed = firstScreen.phase === 'failed'
  const rows = useMemo(() => firstLookRows(firstScreen.turn, failed), [firstScreen.turn, failed])
  if (!bot) {
    return null
  }
  const reading = rows.some((row) => row.state === 'running')
  return (
    <div className="scrollbar-sleek absolute inset-0 flex flex-col items-center justify-center-safe overflow-y-auto px-4 py-5">
      <div className="flex w-96 max-w-full shrink-0 flex-col gap-4">
        <div className="flex min-w-0 flex-col items-center text-center [overflow-wrap:anywhere]">
          <BotAvatar
            bot={bot}
            size="large"
            className={cn(
              'size-14 rounded-2xl text-3xl',
              !failed && isVisible && 'animate-pulse motion-reduce:animate-none'
            )}
          />
          <h2 className="pt-2 text-xl font-semibold text-chat-foreground-strong">{bot.name}</h2>
          <p className="pt-1 text-sm text-chat-foreground-faint" role="status">
            {failed
              ? t('bots.firstScreen.failed', 'Couldn’t finish setting up')
              : t('bots.firstScreen.subtitle', 'Your new bot · runs your {{agent}}', {
                  agent: recomputeOn([revision, statuses], () =>
                    botAgentLabel(bot.agent, bot.hostId, statuses)
                  )
                })}
          </p>
        </div>
        <BotSetupSteps bot={bot} firstScreen={firstScreen} isVisible={isVisible} />
        {rows.length > 0 ? (
          <div className="flex flex-col gap-2">
            <span className="text-xs text-chat-foreground-faint">
              {reading || !failed
                ? t('bots.firstScreen.reading', 'Getting to know your setup…')
                : t('bots.firstScreen.read', 'Getting to know your setup')}
            </span>
            {rows.map((row) => (
              <div key={row.area} className="flex items-start gap-2 text-sm text-chat-foreground">
                <span className="flex h-5 w-3.5 shrink-0 items-center justify-center text-chat-foreground-faint">
                  <RowMark state={row.state} />
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{firstLookRowText(row, t)}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

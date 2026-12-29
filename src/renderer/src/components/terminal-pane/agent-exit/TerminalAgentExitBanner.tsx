import { RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  nativeChatAgentExitWording,
  type NativeChatAgentExit
} from '#shared/native-chat/agent-presence/native-chat-agent-presence'
import { terminalAgentExitOffer } from '#shared/terminal/agent-exit/terminal-agent-exit-offer'
import { nativeChatAgentRestartFailureText } from '../../native-chat/session/status/native-chat-agent-restart-copy'
import { PaneTopWarningBanner } from '../appearance/pane-top-banner/PaneTopWarningBanner'
import { useTerminalAgentExit, type TerminalAgentExit } from './use-terminal-agent-exit'

/** Offers a terminal's exited agent back in place: asks after a crash or kill, one quiet line after a clean exit. */
export function TerminalAgentExitBanner({
  tabId,
  leafId,
  hidden
}: {
  tabId: string
  leafId: string
  /** Shows nothing but keeps watching, so the agent it saw is still known when the banner shows again. */
  hidden: boolean
}): React.JSX.Element | null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalAgentExitResumePrompt !== false
  )
  return enabled ? (
    <TerminalAgentExitWatch paneKey={makePaneKey(tabId, leafId)} hidden={hidden} />
  ) : null
}

function TerminalAgentExitWatch({
  paneKey,
  hidden
}: {
  paneKey: string
  hidden: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const exited = useTerminalAgentExit(paneKey)
  if (!exited || hidden) {
    return null
  }
  const { agent, exit, restart, dismiss } = exited
  const label = formatAgentTypeLabel(agent)
  const phase = restart.phase
  const restarting = phase.kind === 'restarting'
  const status = restarting
    ? phase.mode === 'resume'
      ? t('terminal.agentExit.resuming', 'Resuming {{agent}}…', { agent: label })
      : t('terminal.agentExit.starting', 'Starting a new {{agent}} session…', {
          agent: label
        })
    : phase.kind === 'failed'
      ? nativeChatAgentRestartFailureText(phase.reason, label, t)
      : null
  const offer = terminalAgentExitOffer(exit.exitCode)
  if (offer === 'none') {
    return null
  }
  if (offer === 'offer') {
    return (
      <PaneTopWarningBanner
        tone="quiet"
        actionPlacement="start"
        title={status ?? t('terminal.agentExit.exited', '{{agent}} exited.', { agent: label })}
        primaryAction={
          <>
            <RestartButtons exited={exited} restarting={restarting} size="xs-compact" />
            {restarting ? null : (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('terminal.paneTopBanner.dismiss', 'Dismiss')}
                onClick={dismiss}
              >
                <X />
              </Button>
            )}
          </>
        }
      />
    )
  }
  return (
    <PaneTopWarningBanner
      title={status ?? terminalAgentExitTitle(exit, label, t)}
      body={
        status
          ? undefined
          : restart.canResume
            ? t(
                'terminal.agentExit.resumeBody',
                'Resume the previous chat to continue the conversation in this terminal.'
              )
            : undefined
      }
      primaryAction={<RestartButtons exited={exited} restarting={restarting} size="xs" />}
      onDismiss={restarting ? undefined : dismiss}
      onDontShowAgain={
        restarting
          ? undefined
          : () =>
              void useAppStore.getState().updateSettings({ terminalAgentExitResumePrompt: false })
      }
    />
  )
}

function RestartButtons({
  exited,
  restarting,
  size
}: {
  exited: TerminalAgentExit
  restarting: boolean
  size: 'xs' | 'xs-compact'
}): React.JSX.Element {
  const t = useTranslate()
  const { restart } = exited
  const resumeLabel = t('terminal.agentExit.resumePreviousChat', 'Resume previous chat')
  const freshLabel = t('terminal.agentExit.startNewSession', 'Start new session')
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size={size}
        disabled={restarting}
        onClick={() => restart.restart(restart.canResume ? 'resume' : 'fresh')}
      >
        {restarting ? <LoadingSpinner className="size-3" /> : <RotateCw />}
        {restart.canResume ? resumeLabel : freshLabel}
      </Button>
      {restart.canResume ? (
        <Button
          type="button"
          variant="ghost"
          size={size}
          disabled={restarting}
          onClick={() => restart.restart('fresh')}
        >
          {freshLabel}
        </Button>
      ) : null}
    </>
  )
}

function terminalAgentExitTitle(exit: NativeChatAgentExit, agent: string, t: Translate): string {
  const wording = nativeChatAgentExitWording(exit.exitCode)
  switch (wording.kind) {
    case 'killed':
      return t(
        'terminal.agentExit.killed',
        '{{agent}} was killed (exit {{code}}, often out of memory)',
        { agent, code: wording.code }
      )
    case 'signal':
      return t('terminal.agentExit.stoppedBySignal', '{{agent}} was stopped by {{signal}}', {
        agent,
        signal: wording.signal
      })
    case 'code':
      return t('terminal.agentExit.exitedWithCode', '{{agent}} exited with code {{code}}', {
        agent,
        code: wording.code
      })
    case 'plain':
      return t('terminal.agentExit.exited', '{{agent}} exited.', { agent })
  }
}

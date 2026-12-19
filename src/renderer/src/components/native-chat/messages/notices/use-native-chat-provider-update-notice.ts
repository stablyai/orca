import { useState } from 'react'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { agentPermissionSettingsSourceName } from '../../../../../../shared/agent-launch/permissions/agent-permission-settings-source'
import type { RestartAgentOutcome } from '../../../../../../shared/rpc-contract/structured-agent-session/restart-agent-params'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '../../../../i18n/use-translate'
import { useNativeChatPaneMountedRef } from '../../pane/ownership/native-chat-pane-lifetime'
import {
  useStructuredAgentSessionProviderUpdate,
  useStructuredAgentSessionRunsNoAgent
} from '../../session/status/structured-agent-session-status-hooks'
import {
  nativeChatNoticeFromError,
  type NativeChatComposerNotice
} from '../../composer/controls/native-chat-composer-notice'

// Each press names its chat: a reused pane must not show one chat's answer in another.
type Restart = { chat: string } & (
  | { phase: 'restarting' }
  | { phase: 'answered'; outcome: RestartAgentOutcome }
  | { phase: 'failed'; error: unknown }
)

/** Says when the host has a newer agent installed than this chat runs, and restarts it on request. */
export function useNativeChatProviderUpdateNotice({
  sessionId,
  target,
  agent,
  agentLabel,
  working
}: {
  sessionId: string
  target: RuntimeClientTarget
  agent: string
  agentLabel: string
  working: boolean
}): NativeChatComposerNotice | null {
  const t = useTranslate()
  const update = useStructuredAgentSessionProviderUpdate(sessionId, target)
  const runsNoAgent = useStructuredAgentSessionRunsNoAgent(sessionId, target)
  const chat = target.kind === 'local' ? sessionId : `${target.environmentId}\n${sessionId}`
  // The installed version each chat's notice was dismissed for, kept per chat for a return to it.
  const [dismissed, setDismissed] = useState<Readonly<Record<string, string>>>({})
  const [lastRestart, setRestart] = useState<Restart | null>(null)
  const restart = lastRestart?.chat === chat ? lastRestart : null
  const mountedRef = useNativeChatPaneMountedRef()
  const [wasWorking, setWasWorking] = useState(working)
  if (working !== wasWorking) {
    setWasWorking(working)
    // A turn starting or ending outdates the last answer, and one still on its way.
    setRestart(null)
  }
  const program = agentPermissionSettingsSourceName(agent)
  // A press with no answer (a timeout, say) still settled once the host, in live contact, runs no
  // agent for the chat; a dropped update alone is no proof, since a rollback drops it too.
  // Neither names a version: the next launch runs whatever is installed by then.
  if (
    (restart?.phase === 'answered' && restart.outcome !== 'busy') ||
    (restart?.phase === 'failed' && !update && runsNoAgent)
  ) {
    return {
      key: 'provider-update',
      kind: 'update',
      text:
        restart.phase === 'answered' && restart.outcome === 'stopped'
          ? t(
              'components.native-chat.providerUpdate.restarted',
              'Restarted. Your next message starts the installed {{program}} and continues this conversation.',
              { program }
            )
          : t(
              'components.native-chat.providerUpdate.notRunning',
              'Your next message starts the installed {{program}} and continues this conversation.',
              { program }
            ),
      onDismiss: () => setRestart(null)
    }
  }
  const run = (): void => {
    const pressed: Restart = { chat, phase: 'restarting' }
    setRestart(pressed)
    // Only the press still on screen takes the answer; a retired or newer one drops it.
    const settle = (next: Restart) =>
      mountedRef.current && setRestart((current) => (current === pressed ? next : current))
    callStructuredAgentSession<{ outcome: RestartAgentOutcome }>(
      target,
      'agentSession.restartAgent',
      { sessionId }
    ).then(
      ({ outcome }) => settle({ chat, phase: 'answered', outcome }),
      (error: unknown) => settle({ chat, phase: 'failed', error })
    )
  }
  const action = {
    label: t('components.native-chat.providerUpdate.restart', 'Restart chat'),
    onClick: run,
    disabled: working,
    pending: restart?.phase === 'restarting'
  }
  const dismissedNow = update !== undefined && dismissed[chat] === update.installedVersion
  // An unconfirmed restart keeps its error and Retry even once the update itself is gone.
  if (restart?.phase === 'failed' && !dismissedNow) {
    return {
      key: 'provider-update',
      kind: 'error',
      ...nativeChatNoticeFromError(
        restart.error,
        t(
          'components.native-chat.providerUpdate.failed',
          'Couldn’t confirm that this chat restarted.'
        )
      ),
      action,
      onDismiss: () => {
        setRestart(null)
        if (update) {
          setDismissed((all) => ({ ...all, [chat]: update.installedVersion }))
        }
      }
    }
  }
  if (!update || dismissedNow) {
    return null
  }
  const versions = {
    program,
    installed: update.installedVersion,
    running: update.runningVersion
  }
  return {
    key: 'provider-update',
    kind: 'update',
    text:
      restart?.phase === 'answered'
        ? t(
            'components.native-chat.providerUpdate.busy',
            '{{agent}} still has work open in this chat, so it kept running. Try again when it finishes.',
            { agent: agentLabel }
          )
        : working
          ? t(
              'components.native-chat.providerUpdate.availableWhileWorking',
              '{{program}} {{installed}} is installed. This chat is still running {{running}} and can restart when this turn ends.',
              versions
            )
          : t(
              'components.native-chat.providerUpdate.available',
              '{{program}} {{installed}} is installed. This chat is still running {{running}}.',
              versions
            ),
    action,
    onDismiss: () => setDismissed((all) => ({ ...all, [chat]: update.installedVersion }))
  }
}

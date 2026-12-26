import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { DropdownMenuCheckboxItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useHostSetting } from '@/components/settings/host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AGENT_SESSION_CLOUD_WORKERS_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const NOT_WRITTEN_HERE = (): void => undefined

/** Whether this chat's agent may start cloud workers. Until someone changes it here, it shows the
 *  host's setting. */
export function NativeChatCloudWorkersItem({
  target,
  sessionId,
  agentLabel
}: {
  target: RuntimeClientTarget
  sessionId: string
  agentLabel: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const supported =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_CLOUD_WORKERS_RUNTIME_CAPABILITY
    ) === 'supported'
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  useEffect(() => (supported ? feed.activate() : undefined), [supported, feed])
  const subscribe = useCallback(
    (listener: () => void) => feed.subscribeSession(sessionId, listener),
    [feed, sessionId]
  )
  const chosen = useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.cloudWorkers
  )
  const failed = t(
    'components.native-chat.cloudWorkers.updateFailed',
    "Couldn't change cloud workers for this chat. Try again."
  )
  const { setting } = useHostSetting({
    owner: target,
    settingKey: 'orchestrationCloudWorkersEnabled',
    localSettings: useAppStoreKey('settings') ?? {},
    updateLocalSettings: NOT_WRITTEN_HERE,
    updateFailedMessage: failed
  })
  if (!supported) {
    return null
  }
  const byDefault = setting.state === 'ready' ? setting.value : undefined
  const on = chosen === undefined ? byDefault : chosen === 'on'
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={on === true}
        disabled={on === undefined}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => {
          callStructuredAgentSession(target, 'agentSession.setCloudWorkers', {
            sessionId,
            value: checked === true ? 'on' : 'off'
          }).catch(() => toast.error(failed))
        }}
      >
        <div className="min-w-0 py-0.5">
          <span>{t('components.native-chat.cloudWorkers.title', 'Cloud workers')}</span>
          <div className="text-xs font-normal text-muted-foreground">
            {t(
              'components.native-chat.cloudWorkers.description',
              "This agent can send long or heavy tasks to {{agent}}'s cloud and keep working here.",
              { agent: agentLabel }
            )}
          </div>
        </div>
      </DropdownMenuCheckboxItem>
    </>
  )
}

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { decideHostAgentHooks } from '@/runtime/agent-launch-settings/host-agent-hook-actions'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

const shown = new Set<string>()

export function showRemoteAgentHookInstallToast(
  host: Pick<
    PublicKnownRuntimeEnvironment,
    'id' | 'name' | 'hostKeyFingerprint' | 'pairingRevision' | 'createdAt'
  >,
  { agents, installId }: Extract<RuntimeClientEvent, { type: 'remoteAgentHooksAdded' }>
): void {
  if (agents.length === 0) {
    return
  }
  const key = `orca.remote-agent-hook-notice:${host.hostKeyFingerprint ?? host.id}`
  if (shown.has(key)) {
    return
  }
  shown.add(key)
  try {
    if (localStorage.getItem(key) === '1') {
      return
    }
    localStorage.setItem(key, '1')
  } catch {
    // A storage-restricted client can still deduplicate reconnects in this window.
  }

  const target = { kind: 'environment', environmentId: host.id } as const
  const settingsAction = {
    ...openAgentSettingsAction(target),
    label: translate('remoteAgentHookNotice.settings', 'Settings')
  }
  toast.success(
    translate('remoteAgentHookNotice.added', 'Hooks added on {{host}}', { host: host.name }),
    {
      description: translate(
        'remoteAgentHookNotice.description',
        'Agent status hooks are on for this computer.'
      ),
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
      action: {
        label: translate('remoteAgentHookNotice.undo', 'Undo'),
        onClick: () => {
          void Promise.allSettled(
            Array.from(new Set(agents), (agent) =>
              decideHostAgentHooks(
                { environmentId: host.id, pairingRevision: host.pairingRevision ?? host.createdAt },
                agent,
                'declined',
                installId
              )
            )
          ).then((results) => {
            if (
              results.some(
                (result) =>
                  result.status === 'rejected' ||
                  result.value.statuses.some((status) => status.state === 'error')
              )
            ) {
              toast.error(
                translate('remoteAgentHookNotice.undoFailed', 'Couldn’t undo hooks on {{host}}', {
                  host: host.name
                }),
                { action: settingsAction }
              )
            }
          })
        }
      },
      cancel: settingsAction
    }
  )
}

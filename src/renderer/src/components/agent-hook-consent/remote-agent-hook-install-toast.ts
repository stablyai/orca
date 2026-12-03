import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { decideHostAgentHooks } from '@/runtime/agent-launch-settings/host-agent-hook-actions'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

const STORAGE_KEY = 'orca.remote-agent-hook-notices'
const MAX_REMEMBERED_HOSTS = 1024
const shown = new Set<string>()
let historyLoaded = false

function rememberNotice(key: string): boolean {
  if (!historyLoaded) {
    historyLoaded = true
    try {
      const persisted: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
      if (Array.isArray(persisted)) {
        for (const recorded of persisted.slice(-MAX_REMEMBERED_HOSTS)) {
          if (typeof recorded === 'string') {
            shown.add(recorded)
          }
        }
      }
    } catch {
      // Keep deduplication within the window when storage is unavailable.
    }
  }
  if (shown.has(key)) {
    return false
  }
  if (shown.size === MAX_REMEMBERED_HOSTS) {
    const oldest = shown.values().next().value
    if (oldest !== undefined) {
      shown.delete(oldest)
    }
  }
  shown.add(key)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...shown]))
  } catch {
    // The in-memory copy still deduplicates reconnects.
  }
  return true
}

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
  if (!rememberNotice(host.hostKeyFingerprint ?? host.id)) {
    return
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
      action: settingsAction,
      cancel: {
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
                  result.value.statuses.length === 0 ||
                  result.value.statuses.some(
                    (status) => status.state === 'error' || status.managedHooksPresent
                  )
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
      }
    }
  )
}

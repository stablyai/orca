import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  isExecutionHostHidden,
  normalizeHiddenExecutionHostIds
} from '../../../../../../shared/execution-host/hidden-remote-hosts'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  formatRelayedWslHostDetail,
  formatRelayedWslHostLabel,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { setRemoteHostHidden } from '@/runtime/hosts/hidden/hidden-remote-hosts'
import { useHiddenExecutionHostIds } from '@/runtime/hosts/hidden/use-hidden-remote-hosts'
import { Button } from '../../../ui/button'
import { ServerListRow, ServerRowChip } from '../../host-rows/ServerListRow'

type HiddenRelayedHostEntry = {
  hostId: ExecutionHostId
  name: string
  detail: string
  parentHidden: boolean
  parentName: string | null
}

/** Settings → Remote Orca Servers: surfaces hidden relayed WSL hosts so users can always restore them. */
export function HiddenRelayedWslHostsSection(): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const settings = useAppStoreKey('settings')
  const hiddenHostIds = useHiddenExecutionHostIds()
  const relayedSnapshot = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )

  const configuredEnvIds = new Set(runtimeEnvironments.map((environment) => environment.id))
  const explicitHiddenIds = new Set(
    normalizeHiddenExecutionHostIds(settings?.hiddenExecutionHostIds)
  )
  const entries: HiddenRelayedHostEntry[] = []
  const seen = new Set<ExecutionHostId>()

  // 1. Live relayed WSL hosts that are directly hidden; preserve parent dependency when parent is also hidden.
  for (const view of relayedSnapshot.values()) {
    const hostId = toRuntimeExecutionHostId(view.environmentId)
    if (!explicitHiddenIds.has(hostId)) {
      continue
    }
    seen.add(hostId)
    const parentHostId = toRuntimeExecutionHostId(view.pairedEnvironmentId)
    const parentHidden = isExecutionHostHidden(parentHostId, hiddenHostIds)
    entries.push({
      hostId,
      name: formatRelayedWslHostLabel(view.distro, view.pairedName, t),
      detail: formatRelayedWslHostDetail(t),
      parentHidden,
      parentName: view.pairedName
    })
  }

  // 2. Persisted hidden runtime host IDs not in saved runtimeEnvironments (e.g. offline relayed WSL hosts).
  for (const hostId of explicitHiddenIds) {
    if (seen.has(hostId)) {
      continue
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind !== 'runtime' || configuredEnvIds.has(parsed.environmentId)) {
      continue
    }
    seen.add(hostId)
    const displayOverride = settings?.hostSettingOverrides?.[hostId]?.displayLabel
    entries.push({
      hostId,
      name: displayOverride || parsed.environmentId,
      detail: formatRelayedWslHostDetail(t),
      parentHidden: false,
      parentName: null
    })
  }

  if (entries.length === 0) {
    return null
  }

  const handleShowHost = (entry: HiddenRelayedHostEntry): void => {
    void setRemoteHostHidden(entry.hostId, false).then(
      () => {
        if (!mountedRef.current) {
          return
        }
        toast.success(
          t('settings.remoteHosts.shownToast', '{{name}} is visible again.', {
            name: entry.name
          })
        )
      },
      (err: unknown) => {
        if (!mountedRef.current) {
          return
        }
        toast.error(
          readIpcErrorDetail(err) ??
            t('settings.remoteHosts.toggleFailed', 'Failed to update host visibility')
        )
      }
    )
  }

  return (
    <div className="scroll-mt-8 space-y-2" data-settings-section="hidden-relayed-wsl-hosts">
      <div className="min-w-0 space-y-0.5 px-4">
        <div className="text-xs font-medium text-muted-foreground">
          {t('settings.remoteHosts.hiddenRelayedTitle', 'Hidden WSL hosts on paired servers')}
        </div>
      </div>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {entries.map((entry) => (
          <ServerListRow
            key={entry.hostId}
            layout="inline-status"
            name={entry.name}
            descriptor={entry.detail}
            chips={<ServerRowChip>{t('settings.remoteHosts.hiddenChip', 'Hidden')}</ServerRowChip>}
            meta={
              entry.parentHidden && entry.parentName ? (
                <span className="truncate">
                  {t(
                    'settings.remoteHosts.hiddenWithParent',
                    'Show {{parent}} first to restore this host.',
                    { parent: entry.parentName }
                  )}
                </span>
              ) : undefined
            }
            status={null}
            primaryAction={
              entry.parentHidden ? null : (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => handleShowHost(entry)}
                >
                  {t('settings.remoteHosts.showHost', 'Show host')}
                </Button>
              )
            }
          />
        ))}
      </div>
    </div>
  )
}

import { useState } from 'react'
import { Plus } from 'lucide-react'
import type {
  WslHostConnectIntent,
  WslHostPastLiveTerminals
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { toast } from 'sonner'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '../../../sidebar/host-admission/ssh/AddRemoteHostDialog'
import { HostRemoveDialog } from '../../../sidebar/host-lifecycle/HostRemoveDialog'
import { WslHostRestartAsWslHostDialog } from './WslHostRestartAsWslHostDialog'
import {
  useWslHostsAcceptNewWork,
  useWslHostsPaused,
  useWslHostsEnabled,
  useWslHostServerFilesMissing,
  wslHostsAvailable
} from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  getWslHostServerFilesMissingLabel,
  getWslHostsPausedLabel,
  getWslHostsTurnedOffLabel
} from '../../../sidebar/host-admission/wsl/wsl-host-row-status'
import { Button } from '../../../ui/button'
import { WslMoveUnfinishedNotice } from '../../../wsl-move/WslMoveUnfinishedNotice'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { WslHostRow } from './WslHostRow'
import { useWslHostConnectOnLaunch } from './use-wsl-host-connect-on-launch'
import { WslHostsEnabledSetting } from './WslHostsEnabledSetting'
import { isExecutionHostHidden } from '../../../../../../shared/execution-host/hidden-remote-hosts'
import { setRemoteHostHidden } from '@/runtime/hosts/hidden/hidden-remote-hosts'
import { useHiddenExecutionHostIds } from '@/runtime/hosts/hidden/use-hidden-remote-hosts'

/** Settings → Orca servers: the WSL hosts switch and the distros added as hosts (Windows). */
export function WslHostsSection({
  onChanged
}: {
  onChanged: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  // Read WSL hosts directly because the remote-server catalog excludes them.
  const environments = useAppStoreKey('runtimeEnvironments')
  const enabled = useWslHostsEnabled()
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const paused = useWslHostsPaused()
  const serverFilesMissing = useWslHostServerFilesMissing()
  // Share unavailable reasons across every listing of the host.
  const unavailableLabel = serverFilesMissing
    ? getWslHostServerFilesMissingLabel(t)
    : enabled
      ? null
      : getWslHostsTurnedOffLabel(t)
  const statuses = useAppStoreKey('wslHostStatuses')
  const [dialogMode, setDialogMode] = useState<AddRemoteHostMode | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<PublicKnownRuntimeEnvironment | null>(null)
  // Forcing past an uncounted census may end terminals the server runs itself, so it asks first.
  const [confirmingForceId, setConfirmingForceId] = useState<string | null>(null)
  const [restarting, setRestarting] = useState<PublicKnownRuntimeEnvironment | null>(null)
  const hosts = environments.filter(isWslHostRuntimeEnvironment)
  const connectOnLaunch = useWslHostConnectOnLaunch(hosts)
  const hiddenHostIds = useHiddenExecutionHostIds()
  const handleToggleHidden = (
    environment: PublicKnownRuntimeEnvironment,
    hidden: boolean
  ): void => {
    void setRemoteHostHidden(toRuntimeExecutionHostId(environment.id), hidden).then(
      () => {
        toast.success(
          hidden
            ? t(
                'settings.remoteHosts.hiddenToast',
                '{{name}} is hidden. Re-enable it anytime in Settings.',
                { name: environment.name }
              )
            : t('settings.remoteHosts.shownToast', '{{name}} is visible again.', {
                name: environment.name
              })
        )
      },
      (err: unknown) => {
        toast.error(
          readIpcErrorDetail(err) ??
            t('settings.remoteHosts.toggleFailed', 'Failed to update host visibility')
        )
      }
    )
  }
  // The switch stays reachable while off; disabled hosts stay listed so projects cannot appear to vanish.
  if (!wslHostsAvailable()) {
    return null
  }

  const connect = async (
    environmentId: string,
    intent?: WslHostConnectIntent,
    pastLiveTerminals?: WslHostPastLiveTerminals
  ): Promise<void> => {
    const api = window.api.runtimeEnvironments?.wslHosts
    if (!api || connectingId) {
      return
    }
    setConnectingId(environmentId)
    try {
      // Update retries a deferred or skipped update behind the terminal check; Force passes it.
      await api.connect({
        environmentId,
        // The row's Connect is the user's click; a replaced distro's new server may pair here.
        acceptReplacedDistro: true,
        ...(intent ? { intent } : {}),
        ...(pastLiveTerminals ? { pastLiveTerminals } : {})
      })
      onChanged()
    } catch (error) {
      // The main process's message is for the user; Electron's wrapper and the class name aren't.
      toast.error(readIpcErrorDetail(error) ?? String(error))
    } finally {
      setConnectingId(null)
    }
  }

  return (
    <div className="scroll-mt-8 space-y-2" data-settings-section="wsl-hosts">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium">
            {t('auto.components.settings.wslHosts.title', 'WSL hosts')}
          </div>
          <p className="text-xs text-muted-foreground">
            {unavailableLabel ??
              (paused
                ? getWslHostsPausedLabel(t)
                : t(
                    'auto.components.settings.wslHosts.description',
                    'Each distro runs its own Orca server. Click Start, open a terminal or connect here to start a stopped distro.'
                  ))}
          </p>
        </div>
        {acceptsNewWork ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={serverFilesMissing}
            onClick={() => setDialogMode('wsl')}
          >
            <Plus />
            {t('auto.components.settings.wslHosts.add', 'Add WSL distro')}
          </Button>
        ) : null}
      </div>
      <WslHostsEnabledSetting />
      {hosts.length > 0 ? (
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          {hosts.map((environment) => {
            // A distro list: WSL registers a handful at most, so no bounded host picker.
            return (
              <WslHostRow
                key={environment.id}
                environment={environment}
                status={statuses[environment.id]}
                unavailableLabel={unavailableLabel}
                acceptsNewWork={acceptsNewWork}
                connectingId={connectingId}
                confirmingForceId={confirmingForceId}
                setConfirmingForceId={setConfirmingForceId}
                connect={connect}
                onRestart={setRestarting}
                onRemove={setRemoving}
                isHidden={isExecutionHostHidden(
                  toRuntimeExecutionHostId(environment.id),
                  hiddenHostIds
                )}
                onToggleHidden={handleToggleHidden}
                connectOnLaunch={connectOnLaunch.isOn(environment.id)}
                onConnectOnLaunchChange={
                  connectOnLaunch.set
                    ? (enabled) => connectOnLaunch.set?.(environment.id, enabled)
                    : null
                }
              />
            )
          })}
        </div>
      ) : null}
      {enabled && !serverFilesMissing ? <WslMoveUnfinishedNotice /> : null}
      <WslHostRestartAsWslHostDialog
        hostName={restarting?.name ?? null}
        onOpenChange={(open) => {
          if (!open) {
            setRestarting(null)
          }
        }}
        onConfirm={() => {
          const environmentId = restarting?.id
          setRestarting(null)
          if (environmentId) {
            void connect(environmentId, 'restart-as-wsl-host')
          }
        }}
      />
      {removing ? (
        <HostRemoveDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setRemoving(null)
              onChanged()
            }
          }}
          hostId={toRuntimeExecutionHostId(removing.id)}
          label={removing.name}
          target={{ kind: 'wsl', environmentId: removing.id }}
        />
      ) : null}
      <AddRemoteHostDialog
        mode={dialogMode}
        onOpenChange={(mode) => {
          setDialogMode(mode)
          if (mode === null) {
            onChanged()
          }
        }}
      />
    </div>
  )
}

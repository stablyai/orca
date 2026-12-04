import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import type { ManagedServerLifecycle } from '../managed-servers/use-managed-server-lifecycle'

export type RuntimeServerRowProps = {
  environment: PublicKnownRuntimeEnvironment
  /** Other saved servers with this one's host key: the same machine paired twice. */
  duplicateOfNames?: readonly string[]
  details: RuntimeHostDetails | undefined
  isActive: boolean
  remoteUpdate: RemoteServerUpdateEntry | undefined
  remoteServerUpdatesRunning: boolean
  connecting: boolean
  switching: boolean
  disconnecting: boolean
  removing: boolean
  isBusy: boolean
  /** The SSH-access API and hosts; absent where managed servers aren't available (web). */
  sshAccessApi?: Pick<ManagedOrcadPreloadApi, 'linkSshAccess' | 'unlinkSshAccess'> | null
  sshTargets?: SshTarget[]
  managed?: ManagedServerLifecycle | null
  onDisconnect: (environment: PublicKnownRuntimeEnvironment) => void
  onConnect: (environment: PublicKnownRuntimeEnvironment) => void
  onRename?: (selector: string, name: string) => Promise<void>
  onRemove: (environment: PublicKnownRuntimeEnvironment) => void
  onMakeDefault?: (
    environment: PublicKnownRuntimeEnvironment,
    trigger: HTMLButtonElement | null
  ) => void
  /** Desktop only: send new projects back to this computer from the default server's menu. */
  onMakeLocalDefault?: (trigger: HTMLButtonElement | null) => void
  onCheckForUpdates?: (options: UpdateCheckOptions, trigger: HTMLButtonElement | null) => void
  onChanged?: () => void
  /** Re-reads SSH hosts; the route dialog lists them. */
  onRefreshSshTargets?: () => void
  /** Re-probes every server; offered when the host answered but Orca didn't. */
  onRecheck?: () => void
  rechecking?: boolean
}

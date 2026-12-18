import { useState } from 'react'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import { getRuntimeServerProblemLine, getRuntimeServerRoute } from './runtime-server-row-meta'
import { RuntimeServerRowInfo } from './runtime-server-row-info'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  formatRuntimeEndpointAddress,
  getRuntimeServerStatusIndicator,
  getRuntimeServerVersionText
} from './runtime-server-row-presentation'

import type { RuntimeHostDetails } from '../catalog/runtime-environment-host-details'
import { RuntimeServerRowDetails } from './runtime-server-row-details'
import { useRuntimeServerRowState } from './runtime-server-row-state'
import {
  ServerRowDetailsToggle,
  isHealthyServerRowStatus,
  type ServerRowStatus
} from '../../host-rows/ServerListRow'
import { RuntimeSshAccessControl } from '../ssh-access/RuntimeSshAccessControl'
import {
  getManagedServerSummary,
  ManagedServerConfirmations,
  ManagedServerDetailLines,
  managedServerHasConfirmation,
  managedServerForgettable
} from '../managed-servers/managed-server-row-content'
import type { ManagedServerLifecycle } from '../managed-servers/use-managed-server-lifecycle'

export const NO_SSH_TARGETS: SshTarget[] = []
const NO_DUPLICATES: readonly string[] = []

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

export function useRuntimeServerRowDisplay({
  environment,
  details,
  remoteUpdate,
  connecting,
  disconnecting,
  sshTargets = NO_SSH_TARGETS,
  duplicateOfNames = NO_DUPLICATES,
  managed,
  sshAccessApi,
  onChanged
}: RuntimeServerRowProps) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [expanded, setExpanded] = useState(false)
  const toggleDetails = (): void => setExpanded((v) => !v)
  const row = useRuntimeServerRowState(environment, details)
  const managedForgettable = managed ? managedServerForgettable(managed, row.serverReplaced) : false
  const pendingSshAccess = environment.pendingSshAccessOperation
  const status: ServerRowStatus = getRuntimeServerStatusIndicator(
    {
      connectionState: row.connectionState,
      accessRevoked: row.accessRevoked,
      compatibilityBlocked: row.compatibilityBlocked,
      probeFailed: row.probeFailed,
      connecting,
      disconnecting,
      remoteUpdate,
      managedNotRunning: Boolean(managed?.status && !managed.status.activeVersion),
      managedUpdating: managed?.busy === 'update' || managed?.busy === 'forceUpdate'
    },
    t
  )

  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId)?.endpoint ??
    environment.endpoints[0]?.endpoint ??
    null
  const sshRoute = getRuntimeServerRoute(environment, sshTargets, t)
  const address = formatRuntimeEndpointAddress(endpoint ?? undefined)
  const problemLine = getRuntimeServerProblemLine(
    {
      environment,
      row,
      remoteUpdate,
      managedStatusError: managed?.statusError ?? null,
      managedSummary: managed ? getManagedServerSummary(managed, t) : null,
      managedUpdateAvailable: Boolean(managed?.status?.availableUpdate),
      address,
      duplicateOfNames
    },
    t,
    intlLocale
  )

  const versionText = getRuntimeServerVersionText(
    remoteUpdate,
    managed?.status?.activeAppVersion ??
      managed?.status?.activeVersion ??
      row.descriptorStatus?.appVersion,
    t
  )

  // Narrow rows that already spell out the status leave the full problem to Details.
  const problemYieldsToStatus = !isHealthyServerRowStatus(status)
  const meta = problemLine ? (
    <>
      <span
        className={cn(
          // Shrinks first so the status label before it stays readable.
          'min-w-0 shrink-100 truncate',
          problemLine.destructive && 'text-destructive',
          problemYieldsToStatus && '@max-xs/server-row:hidden'
        )}
      >
        {problemLine.text}
      </span>
      <span
        aria-hidden
        className={cn('shrink-0', problemYieldsToStatus && '@max-xs/server-row:hidden')}
      >
        ·
      </span>
      <ServerRowDetailsToggle expanded={expanded} onToggle={toggleDetails} />
    </>
  ) : (
    <RuntimeServerRowInfo
      location={sshRoute ?? address}
      versionText={versionText}
      remoteUpdate={remoteUpdate}
      managedUpdateAvailable={Boolean(managed?.status?.availableUpdate)}
    />
  )

  const footer =
    pendingSshAccess ||
    expanded ||
    (managed && managedServerHasConfirmation(managed, managedForgettable)) ? (
      <>
        {pendingSshAccess && sshAccessApi ? (
          <RuntimeSshAccessControl
            api={sshAccessApi}
            environment={environment}
            targets={sshTargets}
            onChanged={() => onChanged?.()}
          />
        ) : null}
        {managed ? (
          <ManagedServerConfirmations lifecycle={managed} forgettable={managedForgettable} />
        ) : null}
        {expanded ? (
          <RuntimeServerRowDetails
            endpoint={endpoint}
            details={row.effectiveDetails}
            remoteUpdate={remoteUpdate}
            problem={row.problem ?? problemLine?.text ?? null}
            sshRoute={sshRoute}
            unreachable={row.probeFailed}
          >
            {managed ? <ManagedServerDetailLines lifecycle={managed} /> : null}
          </RuntimeServerRowDetails>
        ) : null}
      </>
    ) : null

  return { row, status, meta, footer, expanded, toggleDetails, managedForgettable }
}

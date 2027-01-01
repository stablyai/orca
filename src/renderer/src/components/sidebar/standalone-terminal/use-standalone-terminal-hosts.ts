import { useMemo, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { buildComposerHosts } from '@/lib/workspace/creation/new-workspace-composer-hosts'
import { buildNoProjectHostOptions } from '@/lib/workspace/creation/no-project-host-options'
import type { ProjectHostSetupOption } from '@/lib/workspace/creation/project-host-setup-options'
import { useRuntimeStatusesView } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'

/** Every host a terminal without a project could run on, and why the others can't. */
export function useStandaloneTerminalHosts(
  selectedHostId: ExecutionHostId | null = null
): ProjectHostSetupOption[] {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatuses = useRuntimeStatusesView()
  // A distro can stop or appear without a status update from the paired machine.
  const relayedWslHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  return useMemo(
    () =>
      recomputeOn([relayedWslHosts], () =>
        buildNoProjectHostOptions(
          buildComposerHosts(
            { repos, settings, sshTargetLabels, sshConnectionStates, runtimeEnvironments },
            runtimeStatuses
          ),
          selectedHostId,
          { startsThread: true, isWebClient: false, connectsSsh: true },
          t
        )
      ),
    [
      repos,
      settings,
      sshTargetLabels,
      sshConnectionStates,
      runtimeEnvironments,
      runtimeStatuses,
      relayedWslHosts,
      selectedHostId,
      t
    ]
  )
}

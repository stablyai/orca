import { useCallback, useEffect, useSyncExternalStore } from 'react'

import {
  getWorktreeExecutionHostId,
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  formatRelayedWslHostLabel,
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { hydrateRuntimeEnvironmentSshState } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useAppStore } from '@/store'
import { useAppStoreKeys3When, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  useAppStoreWithHostStatusesWhen,
  useRuntimeHostDisconnected,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  selectRuntimeAwareSshStatus,
  selectRuntimeAwareSshTargetLabel,
  selectRuntimeAwareSshTargetRemoved
} from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import type { WorktreeCardProps } from './worktree-card-model'

const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe
const getNull = (): null => null

// Module-level so the status selector keeps one identity across renders.
const selectKnownUnreachable = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  isRuntimeHostKnownUnreachable(entry?.snapshot)

// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
const subscribeAppStore = (listener: () => void): (() => void) => useAppStore.subscribe(listener)

const runtimeEnvNameByList = new WeakMap<
  readonly { id: string; name: string }[],
  Map<string, string>
>()

function getRuntimeEnvironmentName(
  environments: readonly { id: string; name: string }[],
  id: string
): string | null {
  let byId = runtimeEnvNameByList.get(environments)
  if (!byId) {
    byId = new Map()
    for (const env of environments) {
      if (!byId.has(env.id)) {
        byId.set(env.id, env.name)
      }
    }
    runtimeEnvNameByList.set(environments, byId)
  }
  return byId.get(id) ?? null
}

/** SSH and remote-runtime host status for a worktree card; registers zero subscriptions for local workspaces. */
export function useWorktreeCardHostStatus({
  worktree,
  repo,
  settings
}: Pick<WorktreeCardProps, 'worktree' | 'repo'> & { settings: GlobalSettings | null }) {
  // Avoid per-card host-qualified scans; twins use direct SSH status for this status-only chip.
  const sshConnectionId = repo?.connectionId ?? null
  const hasSshConnection = Boolean(sshConnectionId)
  const getSshOwnerEnvironmentId = useCallback(
    () =>
      hasSshConnection ? runtimeEnvironmentIdUnlessTwin(getAppStoreState(), worktree.id) : null,
    [hasSshConnection, worktree.id]
  )
  const sshOwnerEnvironmentId = useSyncExternalStore(
    hasSshConnection ? subscribeAppStore : subscribeToNothing,
    hasSshConnection ? getSshOwnerEnvironmentId : getNull,
    getNull
  )
  // Why: runtime-owned SSH targets suppress their ssh:state-changed broadcasts, so don't show a false "disconnected" chip for them.
  const trackDirectSshStatus = Boolean(
    sshConnectionId && !isRuntimeOwnedSshTargetId(sshConnectionId)
  )
  const sshStatus = useAppStoreWithHostStatusesWhen(
    trackDirectSshStatus,
    useCallback(
      (s, statuses) =>
        sshConnectionId
          ? selectRuntimeAwareSshStatus(s, statuses, sshOwnerEnvironmentId, sshConnectionId)
          : null,
      [sshConnectionId, sshOwnerEnvironmentId]
    ),
    null
  )
  useEffect(() => {
    if (sshOwnerEnvironmentId) {
      void hydrateRuntimeEnvironmentSshState(sshOwnerEnvironmentId).catch(() => {})
    }
  }, [sshOwnerEnvironmentId])
  const isSshDisconnected = sshStatus != null && sshStatus !== 'connected'
  // Require positive removal evidence; runtime-owned targets are absent from listTargets by design.
  const sshTargetRemoved = useAppStoreWithHostStatusesWhen(
    trackDirectSshStatus,
    useCallback(
      (s, statuses) =>
        sshConnectionId
          ? selectRuntimeAwareSshTargetRemoved(s, statuses, sshOwnerEnvironmentId, sshConnectionId)
          : false,
      [sshConnectionId, sshOwnerEnvironmentId]
    ),
    false
  )

  const parsedRepoHost = parseExecutionHostId(repo?.executionHostId)
  const runtimeOwnerEnvironmentId =
    worktree.runtimeOwnerEnvironmentId ??
    (parsedRepoHost?.kind === 'runtime' ? parsedRepoHost.environmentId : null)
  const runtimeHostId = runtimeOwnerEnvironmentId
    ? toRuntimeExecutionHostId(runtimeOwnerEnvironmentId)
    : null
  const runtimeEnvironmentName = useAppStoreKeyWhen(
    Boolean(runtimeOwnerEnvironmentId),
    'runtimeEnvironments',
    (environments) =>
      runtimeOwnerEnvironmentId
        ? getRuntimeEnvironmentName(environments, runtimeOwnerEnvironmentId)
        : null,
    null
  )
  const runtimeHostLabel = runtimeHostId
    ? (getHostDisplayLabelOverrides(settings).get(runtimeHostId) ?? runtimeEnvironmentName)
    : null
  const rowHost = getWorktreeExecutionHostId(worktree, repo, runtimeHostId ?? undefined)
  const parsedRowHost = parseExecutionHostId(rowHost)
  const relay =
    parsedRowHost?.kind === 'runtime'
      ? parseRelayedWslHostEnvironmentId(parsedRowHost.environmentId)
      : null
  const listedRelay = useSyncExternalStore(
    relay ? subscribeRelayedWslHosts : subscribeToNothing,
    () => relayedWslHostOf(rowHost),
    getNull
  )
  const pairedName = useAppStoreKeyWhen(
    Boolean(relay),
    'runtimeEnvironments',
    (environments) =>
      relay ? getRuntimeEnvironmentName(environments, relay.pairedEnvironmentId) : null,
    null
  )
  const machine = pairedName || listedRelay?.pairedName
  const distro = listedRelay?.distro || relay?.hostEnvironmentId.replace(/^wsl:/, '')
  const relayedWslHostLabel = relay
    ? (getHostDisplayLabelOverrides(settings).get(rowHost) ??
      (distro && machine ? formatRelayedWslHostLabel(distro, machine, translate) : null))
    : null
  // Missing runtime probe data means unknown, not disconnected.
  const isRuntimeDisconnected = useRuntimeHostDisconnected(runtimeOwnerEnvironmentId || null)
  // Reconnecting hosts are not 'disconnected', but a request to one only waits out the connect bound.
  const isRuntimeKnownUnreachable = useRuntimeHostStatusSelector(
    runtimeOwnerEnvironmentId || null,
    selectKnownUnreachable
  )
  // Why: read the target label from its owning host's store instead of exposing HUB-private SSH metadata as client-local state.
  const sshTargetLabel = useAppStoreKeys3When(
    hasSshConnection,
    'sshTargetLabels',
    'removedSshTargetLabels',
    'sshStateByEnvironment',
    (sshTargetLabels, removedSshTargetLabels, sshStateByEnvironment) =>
      sshConnectionId
        ? selectRuntimeAwareSshTargetLabel(
            { sshTargetLabels, removedSshTargetLabels, sshStateByEnvironment },
            sshOwnerEnvironmentId,
            sshConnectionId
          )
        : '',
    ''
  )

  return {
    sshOwnerEnvironmentId,
    sshStatus,
    isSshDisconnected,
    sshTargetRemoved,
    parsedRepoHost,
    runtimeHostId,
    runtimeHostLabel,
    relayedWslHostLabel,
    isRuntimeDisconnected,
    isRuntimeKnownUnreachable,
    sshTargetLabel
  }
}

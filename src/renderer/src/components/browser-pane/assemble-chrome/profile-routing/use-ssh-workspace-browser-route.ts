import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { PortForwardEntry } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useWorktreeHostConnection } from '@/lib/workspace/ownership/worktree-host-connection-phase'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/browser/workspace/ssh-workspace-browser-route-eligibility'
import type { BrowserLoadFailureRoute } from '../../../../../../shared/browser/navigation/browser-load-failure'
import type { BrowserSessionAttachFailureCause } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { classifyAttachFailureCause } from '../../host-guest/lifecycle/browser-session-attach-failure-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  sshWorkspaceBrowserRouteKey,
  verifiedPartitionByRoute
} from './ssh-workspace-browser-verified-routes'
import { appStoreActions } from '@/store/actions'

export type SshWorkspaceBrowserRouteErrorKind =
  | 'forwarding-blocked'
  | 'ssh-unavailable'
  | 'unknown'
  | BrowserSessionAttachFailureCause

export type SshWorkspaceBrowserRouteState =
  | { kind: 'unrouted' }
  | { kind: 'preparing' }
  | { kind: 'ready'; partition: string; targetId: string; expectedSshTargetGeneration?: number }
  | { kind: 'error'; errorKind: SshWorkspaceBrowserRouteErrorKind; message: string }

export function classifySshWorkspaceBrowserRouteError(
  message: string
): SshWorkspaceBrowserRouteErrorKind {
  if (message.includes('browser_local_route_forwarding_blocked')) {
    return 'forwarding-blocked'
  }
  if (
    message.includes('browser_local_route_ssh_unavailable') ||
    message.includes('browser_tunnel_execution_host_unavailable')
  ) {
    return 'ssh-unavailable'
  }
  return classifyAttachFailureCause(message) ?? 'unknown'
}

export function sshWorkspaceBrowserRouteErrorState(
  error: unknown
): Extract<SshWorkspaceBrowserRouteState, { kind: 'error' }> {
  const message = readIpcErrorDetail(error) ?? String(error)
  return { kind: 'error', errorKind: classifySshWorkspaceBrowserRouteError(message), message }
}

function readyRouteState(
  partition: string,
  targetId: string,
  expectedSshTargetGeneration: number | undefined
): SshWorkspaceBrowserRouteState {
  return {
    kind: 'ready',
    partition,
    targetId,
    ...(expectedSshTargetGeneration !== undefined ? { expectedSshTargetGeneration } : {})
  }
}

function verifiedRouteState(
  routeKey: string,
  targetId: string,
  expectedSshTargetGeneration: number | undefined
): SshWorkspaceBrowserRouteState | null {
  const partition = verifiedPartitionByRoute.get(routeKey)
  return partition ? readyRouteState(partition, targetId, expectedSshTargetGeneration) : null
}

/** Mount only a proxy-verified partition; preparing/failed routes must never fall back to local egress. Unrouted access requires an explicit opt-out. */
export function useSshWorkspaceBrowserRoute(
  worktreeId: string,
  sessionProfileId: string | null
): {
  state: SshWorkspaceBrowserRouteState
  targetId: string | null
  retry: () => void
  tryWithoutProbe: () => void
  browseFromThisDevice: () => void
} {
  const executionHostId = useAppStore((s) => getExecutionHostIdForWorktree(s, worktreeId))
  const browserSshWorkspaceRoutingEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingEnabled
  )
  const browserSshWorkspaceRoutingDisabledTargetIds = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingDisabledTargetIds
  )
  const environments = useAppStoreKey('runtimeEnvironments')
  const probeSkippedTargetIds = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingProbeSkippedTargetIds
  )
  const updateSettings = appStoreActions.updateSettings
  const routeEligibility = resolveSshWorkspaceBrowserRouteEligibility(
    executionHostId,
    { browserSshWorkspaceRoutingEnabled, browserSshWorkspaceRoutingDisabledTargetIds },
    environments
  )
  const sshTargetId = routeEligibility?.targetId ?? null
  const targetId = routeEligibility?.eligible === true ? routeEligibility.targetId : null
  const expectedSshTargetGeneration = routeEligibility?.expectedSshTargetGeneration
  const browserProfileId = sessionProfileId ?? 'default'
  const [attempt, setAttempt] = useState<{ count: number; skipProbe: boolean }>({
    count: 0,
    skipProbe: false
  })
  // Persist “Try anyway”: an allowlist may still forward some sites the probe could not reach; do not re-prompt every launch.
  const skipProbe = attempt.skipProbe || probeSkippedTargetIds?.includes(targetId ?? '') === true
  const routeKey = sshWorkspaceBrowserRouteKey(
    targetId,
    browserProfileId,
    expectedSshTargetGeneration,
    skipProbe
  )
  const [state, setState] = useState<SshWorkspaceBrowserRouteState>(() =>
    targetId
      ? (verifiedRouteState(routeKey, targetId, expectedSshTargetGeneration) ?? {
          kind: 'preparing'
        })
      : { kind: 'unrouted' }
  )
  const hostConnection = useWorktreeHostConnection(worktreeId, { browserRouteTargetId: targetId })
  const routeHost =
    targetId !== null && hostConnection.targetId === targetId ? hostConnection : null
  // Dialing must preserve ready/error views; unrouted or wrong-target state remains unsettled until this target is answered.
  const routeReady =
    state.kind === 'ready' &&
    state.targetId === targetId &&
    state.expectedSshTargetGeneration === expectedSshTargetGeneration &&
    state.partition === verifiedPartitionByRoute.get(routeKey)
  const awaitingHost = routeHost?.phase === 'connecting' && state.kind !== 'error' && !routeReady
  const connectedHostEpoch = routeHost?.connectedEpoch ?? null
  const [seenConnectedHostEpoch, setSeenConnectedHostEpoch] = useState(connectedHostEpoch)
  if (connectedHostEpoch !== seenConnectedHostEpoch) {
    setSeenConnectedHostEpoch(connectedHostEpoch)
    // A connected host epoch rechecks failed/unsettled routes while preserving the user’s probe choice.
    if (connectedHostEpoch !== null && !routeReady) {
      setAttempt((current) => ({ ...current, count: current.count + 1 }))
    }
  }

  useEffect(() => {
    if (!targetId) {
      setState({ kind: 'unrouted' })
      return
    }
    // A verified route stays mounted while main re-confirms; a retired target or profile still reaches the error card.
    const verified = verifiedRouteState(routeKey, targetId, expectedSshTargetGeneration)
    setState(verified ?? { kind: 'preparing' })
    // Preparing during dial can only fail ssh-unavailable; wait for the connected transition.
    if (!verified && awaitingHost) {
      return
    }
    let cancelled = false
    window.api.browser
      .prepareSshWorkspacePartition({
        targetId,
        browserProfileId,
        ...(expectedSshTargetGeneration !== undefined ? { expectedSshTargetGeneration } : {}),
        ...(skipProbe ? { skipProbe: true } : {})
      })
      .then((result) => {
        if (!cancelled) {
          verifiedPartitionByRoute.set(routeKey, result.partition)
          setState(readyRouteState(result.partition, targetId, expectedSshTargetGeneration))
        }
      })
      .catch((error: unknown) => {
        verifiedPartitionByRoute.delete(routeKey)
        if (!cancelled) {
          setState(sshWorkspaceBrowserRouteErrorState(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    targetId,
    expectedSshTargetGeneration,
    browserProfileId,
    skipProbe,
    routeKey,
    attempt,
    awaitingHost
  ])

  // Derive target changes synchronously; stale unrouted/other-target state could mount a local-egress guest before the effect corrects it.
  const effectiveState: SshWorkspaceBrowserRouteState = !targetId
    ? { kind: 'unrouted' }
    : state.kind === 'ready' && !routeReady
      ? (verifiedRouteState(routeKey, targetId, expectedSshTargetGeneration) ?? {
          kind: 'preparing'
        })
      : awaitingHost || state.kind === 'unrouted'
        ? { kind: 'preparing' }
        : state
  const rederive = (nextSkipProbe: boolean): void => {
    // Set preparing with the attempt so the effect can wait for dialing without cancelling its own prepare.
    setState({ kind: 'preparing' })
    setAttempt((current) => ({
      count: current.count + 1,
      skipProbe: nextSkipProbe
    }))
  }
  return {
    state: effectiveState,
    targetId: sshTargetId,
    retry: () => rederive(false),
    tryWithoutProbe: () => {
      // Persist the override so this host isn't re-nagged on every launch.
      if (sshTargetId && probeSkippedTargetIds?.includes(sshTargetId) !== true) {
        updateSettings({
          browserSshWorkspaceRoutingProbeSkippedTargetIds: [
            ...(probeSkippedTargetIds ?? []),
            sshTargetId
          ]
        })
      }
      rederive(true)
    },
    browseFromThisDevice: () => {
      if (!sshTargetId) {
        return
      }
      const disabled = browserSshWorkspaceRoutingDisabledTargetIds ?? []
      if (!disabled.includes(sshTargetId)) {
        updateSettings({
          browserSshWorkspaceRoutingDisabledTargetIds: [...disabled, sshTargetId]
        })
      }
    }
  }
}

function selectSshWorkspaceRouteTargetId(state: AppState, worktreeId: string): string | null {
  return (
    resolveSshWorkspaceBrowserRouteEligibility(
      getExecutionHostIdForWorktree(state, worktreeId),
      state.settings,
      state.runtimeEnvironments
    )?.targetId ?? null
  )
}

function useSshWorkspaceRouteTargetId(worktreeId: string): string | null {
  return useAppStore((s) => selectSshWorkspaceRouteTargetId(s, worktreeId))
}

/** Whether this worktree's desktop-hosted pages browse through its SSH host. */
export function useSshWorkspaceBrowsesThroughHost(worktreeId: string): boolean {
  return useAppStore(
    (s) =>
      resolveSshWorkspaceBrowserRouteEligibility(
        getExecutionHostIdForWorktree(s, worktreeId),
        s.settings,
        s.runtimeEnvironments
      )?.eligible === true
  )
}

const NO_PORT_FORWARDS: readonly PortForwardEntry[] = []

/** The port forwards of the SSH host an SSH-routed page browses through; none for a page on this desktop's network. */
export function useSshRoutedPagePortForwards(
  worktreeId: string,
  sshRouted: boolean
): readonly PortForwardEntry[] {
  return useAppStore((s) => {
    const targetId = sshRouted ? selectSshWorkspaceRouteTargetId(s, worktreeId) : null
    return (targetId && s.portForwardsByConnection[targetId]) || NO_PORT_FORWARDS
  })
}

/** Revoke persisted “Try anyway” on load failure so route hooks probe again and can explain blocked forwarding. */
export function useSshWorkspaceProbeSkipRecheck(worktreeId: string): (() => void) | null {
  const probeSkippedTargetIds = useAppStoreKey(
    'settings',
    (settings) => settings?.browserSshWorkspaceRoutingProbeSkippedTargetIds
  )
  const updateSettings = appStoreActions.updateSettings
  const targetId = useSshWorkspaceRouteTargetId(worktreeId)
  if (!targetId || probeSkippedTargetIds?.includes(targetId) !== true) {
    return null
  }
  return () =>
    updateSettings({
      browserSshWorkspaceRoutingProbeSkippedTargetIds: (probeSkippedTargetIds ?? []).filter(
        (id) => id !== targetId
      )
    })
}

export function useSshWorkspaceBrowserLoadFailureRoute(worktreeId: string): {
  route: BrowserLoadFailureRoute | null
  targetId: string | null
  recheck: (() => void) | null
} {
  const recheck = useSshWorkspaceProbeSkipRecheck(worktreeId)
  const targetId = useSshWorkspaceRouteTargetId(worktreeId)
  const routeConnected =
    useWorktreeHostConnection(worktreeId, { browserRouteTargetId: targetId }).phase === 'connected'
  // Why: after "Try anyway" nothing proved the host forwards ports, so a SOCKS failure can't mean "nothing is running".
  return { targetId, route: recheck ? null : { routed: true, routeConnected }, recheck }
}

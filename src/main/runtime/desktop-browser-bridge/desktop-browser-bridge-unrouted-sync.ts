/** Sync advisory unrouted status onto already-ready shared control sockets (zero new sockets or timers). */
import {
  DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
  type DesktopBrowserBridgeUnroutedReason
} from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { getManagedOrcadFenceEnvironmentId } from '#shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { isRemoteCliControlAllowed } from '#shared/remote-runtime/ssh/ssh-remote-cli-control'
import { isTeamBrowserUseBlocked } from '../../browser/browser-team-policy'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { sharedControlConnections } from '../environments/connections/runtime-environment-connection-caches'
import { isRuntimeEnvironmentManuallyDisconnected } from '../environments/connectivity/runtime-environment-manual-disconnect'
import { persistedStore } from '../../ssh/application/ssh-application-context'
import { isDesktopBrowserBridgeHostStopped } from './desktop-browser-bridge-reconcile'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const UNROUTED_STATUS_TIMEOUT_MS = 10_000

type ReportedUnroutedEntry = {
  socket: object
  socketGeneration: number
  state: DesktopBrowserBridgeUnroutedReason | null | 'uncertain' | 'unsupported'
}

const reportedUnroutedByEnvironmentId = new Map<string, ReportedUnroutedEntry>()

export function sshTargetBrowserUnroutedReason(
  targetId: string,
  settings:
    | Pick<
        GlobalSettings,
        'browserSshWorkspaceRoutingEnabled' | 'browserSshWorkspaceRoutingDisabledTargetIds'
      >
    | undefined = persistedStore?.getSettings()
): DesktopBrowserBridgeUnroutedReason | undefined {
  const globalDisabled = settings?.browserSshWorkspaceRoutingEnabled === false
  const hostDisabled =
    settings?.browserSshWorkspaceRoutingDisabledTargetIds?.includes(targetId) === true
  if (globalDisabled && hostDisabled) {
    return 'both'
  }
  if (globalDisabled) {
    return 'global'
  }
  if (hostDisabled) {
    return 'host'
  }
  return undefined
}

export function isSshTargetBrowsingRouted(targetId: string): boolean {
  return sshTargetBrowserUnroutedReason(targetId) === undefined
}

export function clearDesktopBrowserBridgeUnroutedStatusCache(): void {
  reportedUnroutedByEnvironmentId.clear()
}

export function syncDesktopBrowserBridgeUnroutedStatuses(
  connections: Pick<SshConnectionManager, 'getState'> | null,
  onlyEnvironmentId?: string
): void {
  const desiredByEnv = new Map<string, DesktopBrowserBridgeUnroutedReason | null>()
  const teamBlocked = isTeamBrowserUseBlocked()
  for (const target of getSshTargetRegistryStore()?.getOrcadRuntimeClaims().listTargets() ?? []) {
    const environmentId = getManagedOrcadFenceEnvironmentId(target)
    if (!environmentId || (onlyEnvironmentId && environmentId !== onlyEnvironmentId)) {
      continue
    }
    const eligible =
      !teamBlocked &&
      isRemoteCliControlAllowed(target) &&
      !isDesktopBrowserBridgeHostStopped(target.id) &&
      connections?.getState(target.id)?.status === 'connected' &&
      !isRuntimeEnvironmentManuallyDisconnected(environmentId)
    desiredByEnv.set(
      environmentId,
      eligible ? (sshTargetBrowserUnroutedReason(target.id) ?? null) : null
    )
  }
  // Clear environments we previously reported as unrouted if their target disappeared, and prune closed sockets.
  for (const environmentId of reportedUnroutedByEnvironmentId.keys()) {
    if (onlyEnvironmentId && environmentId !== onlyEnvironmentId) {
      continue
    }
    if (!sharedControlConnections.has(environmentId)) {
      reportedUnroutedByEnvironmentId.delete(environmentId)
      continue
    }
    if (!desiredByEnv.has(environmentId)) {
      desiredByEnv.set(environmentId, null)
    }
  }
  for (const [environmentId, desired] of desiredByEnv) {
    const socket = sharedControlConnections.get(environmentId)?.connection
    if (!socket?.isReady()) {
      continue
    }
    const socketGeneration = socket.socketGeneration.peek()
    const prev = reportedUnroutedByEnvironmentId.get(environmentId)
    const sameSocket = prev?.socket === socket && prev.socketGeneration === socketGeneration
    if (sameSocket && (prev.state === desired || prev.state === 'unsupported')) {
      continue
    }
    if (desired === null && !sameSocket) {
      // A brand-new socket starts with no unrouted status on orcad; drop stale cache without an RPC.
      if (prev !== undefined) {
        reportedUnroutedByEnvironmentId.delete(environmentId)
      }
      continue
    }
    const next: ReportedUnroutedEntry = { socket, socketGeneration, state: desired }
    reportedUnroutedByEnvironmentId.set(environmentId, next)
    const setFallbackState = (state: 'uncertain' | 'unsupported'): void => {
      if (reportedUnroutedByEnvironmentId.get(environmentId) === next) {
        reportedUnroutedByEnvironmentId.set(environmentId, { socket, socketGeneration, state })
      }
    }
    void socket
      .request(
        DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
        { reason: desired },
        UNROUTED_STATUS_TIMEOUT_MS
      )
      .then(
        (response) => {
          if (response && !response.ok) {
            setFallbackState(
              isMethodMissing(response.error, HOSTS_BEFORE.v1_4_314) ? 'unsupported' : 'uncertain'
            )
          }
        },
        () => setFallbackState('uncertain')
      )
  }
}

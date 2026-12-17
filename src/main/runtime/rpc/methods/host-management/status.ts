import { isConsentDesktop } from './agent-cli-consent-desktop'
import { SHARE_SCOPED } from '../../../../../shared/bots/bot-share-rpc-methods'
import { defineMethod, type RpcContext } from '../../core'
import { getRemoteServerUpdaterSnapshot } from '../../../hosts/management/remote-server-updater'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { StatusGetParams } from '../../../../../shared/rpc-contract/host-management/status-params'
import { readHostMachineWithin } from '../../../hosts/platform-probe/runtime-host-machine'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../../../hosts/platform-probe/runtime-machine-name'
import { botShareScopedView } from '../../../../bots/team-share/bot-share-scoped-view'
import { workspaceTeammateOf } from '../../../../bots/team-share/agent-workspace-tracker'
import { ensureBundledMobileWebBundleCheckedAsync } from '../mobile-delivery/bundled-mobile-web-bundle'
import { warmGitBashAvailabilityWithin } from '../../../../pty/shell-startup/git-bash'
import { sessionTabsHideAllAgentSessions } from '../session-tabs/session-tab-agent-status-projection'
import { markCacheableRpcResult } from '../../responses/rpc-response-serialization'

type CliProjectionCacheEntry = {
  runtimeId: unknown
  graphStatus: unknown
  authoritativeWindowId: unknown
  desktopWindowStatus: unknown
  degradations: unknown
  remoteControl: unknown
  appVersion: unknown
  remoteUpdateSupport: unknown
  capabilities: unknown
  projection: unknown
}

const cliProjectionCache = new WeakMap<object, CliProjectionCacheEntry[]>()

function jsonValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return false
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonValuesEqual(value, right[index]))
    )
  }
  const leftEntries = Object.entries(left)
  const rightEntries = Object.entries(right)
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(([key, value]) => {
      const rightEntry = rightEntries.find(([rightKey]) => rightKey === key)
      return rightEntry !== undefined && jsonValuesEqual(value, rightEntry[1])
    })
  )
}

function sameCliProjection(
  entry: CliProjectionCacheEntry,
  status: Omit<CliProjectionCacheEntry, 'projection'>
) {
  return (
    entry.capabilities === status.capabilities &&
    jsonValuesEqual(entry.runtimeId, status.runtimeId) &&
    jsonValuesEqual(entry.graphStatus, status.graphStatus) &&
    jsonValuesEqual(entry.authoritativeWindowId, status.authoritativeWindowId) &&
    jsonValuesEqual(entry.desktopWindowStatus, status.desktopWindowStatus) &&
    jsonValuesEqual(entry.degradations, status.degradations) &&
    jsonValuesEqual(entry.remoteControl, status.remoteControl) &&
    jsonValuesEqual(entry.appVersion, status.appVersion) &&
    jsonValuesEqual(entry.remoteUpdateSupport, status.remoteUpdateSupport)
  )
}

export function receiptStatus(context: RpcContext) {
  const token = isConsentDesktop(context) && context.runtime.agentCliAutoUpdate().loaded?.token()
  return token ? { agentCliReceiptToken: token } : {}
}

export const STATUS_METHODS = [
  defineMethod({
    name: 'status.get',
    permission: 'workspace',
    share: SHARE_SCOPED,
    params: StatusGetParams,
    handler: async (params, context) => {
      const { runtime, pairedDeviceId, clientKind, clientCapabilities } = context
      // Why: a liveness probe needs only an answer; the full status is ~12 KB on every idle probe.
      if (params.probe === true) {
        return { runtimeId: runtime.getRuntimeId(), graphStatus: runtime.getGraphStatus() }
      }
      // A workspace teammate reads the host as a paired client does, all but the update offer
      // (updates are the owner's); any other teammate, only what their Orca checks.
      const teammate = workspaceTeammateOf(context)
      const share = teammate ? undefined : botShareScopedView(context)?.['status.get']
      if (share) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        return share({ ...runtime.getStatus(), appVersion })
      }
      if (params.view === 'cli' && !teammate) {
        const snapshot = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        const status = {
          ...runtime.getStatus(),
          appVersion: snapshot.appVersion,
          remoteUpdateSupport: snapshot.support
        }
        const cacheInput = {
          runtimeId: status.runtimeId,
          graphStatus: status.graphStatus,
          authoritativeWindowId: status.authoritativeWindowId,
          desktopWindowStatus: status.desktopWindowStatus,
          degradations: status.degradations,
          remoteControl: status.remoteControl,
          appVersion: status.appVersion,
          remoteUpdateSupport: status.remoteUpdateSupport,
          capabilities: status.capabilities
        }
        let runtimeProjections = cliProjectionCache.get(runtime)
        if (!runtimeProjections) {
          runtimeProjections = []
          cliProjectionCache.set(runtime, runtimeProjections)
        }
        const cachedProjection = runtimeProjections.find((entry) =>
          sameCliProjection(entry, cacheInput)
        )
        if (cachedProjection) {
          return cachedProjection.projection
        }
        const projection = markCacheableRpcResult({
          runtimeId: status.runtimeId,
          graphStatus: status.graphStatus,
          authoritativeWindowId: status.authoritativeWindowId,
          desktopWindowStatus: status.desktopWindowStatus,
          capabilities: status.capabilities,
          ...(status.degradations ? { degradations: status.degradations } : {}),
          ...(status.remoteControl !== undefined ? { remoteControl: status.remoteControl } : {}),
          appVersion: status.appVersion,
          remoteUpdateSupport: status.remoteUpdateSupport
        })
        runtimeProjections.unshift({ ...cacheInput, projection })
        if (runtimeProjections.length > 32) {
          runtimeProjections.length = 32
        }
        return projection
      }
      // Bound friendly-name waiting below the CLI status timeout; slow lookup falls back to hostname, never host-down.
      // Hardware shares that bound; a slow first probe omits hostMachine until a later read.
      const [, hostMachine] = await Promise.all([
        runtime.machineNameReady(),
        readHostMachineWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
        ensureBundledMobileWebBundleCheckedAsync(),
        warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
      ])
      const snapshot = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
      const hostDescriptor = getPublishedHostDescriptor(runtime.getRuntimeId())
      return {
        ...runtime.getStatus(),
        ...receiptStatus(context),
        ...(hostDescriptor ? { hostDescriptor } : {}),
        ...(hostMachine ? { hostMachine } : {}),
        ...(pairedDeviceId ? { pairedDeviceId } : {}),
        // A phone holding a desktop pairing link sees no chats; this tells it why.
        ...(sessionTabsHideAllAgentSessions(clientKind, clientCapabilities)
          ? { agentSessionsHidden: true }
          : {}),
        appVersion: snapshot.appVersion,
        ...(teammate ? {} : { remoteUpdateSupport: snapshot.support })
      }
    }
  })
]

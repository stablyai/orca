import { isConsentDesktop } from './agent-cli-update'
import { SHARE_SCOPED } from '../../../../../shared/bots/bot-share-rpc-methods'
import { defineMethod, type RpcContext } from '../../core'
import { projectScopeOf } from '../../callers/rpc-caller-scope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import { PROJECT_SCOPED_RUNTIME_CAPABILITIES } from '../../../../../shared/remote-runtime/pairing/project-scoped-method-names'

export function receiptStatus(context: RpcContext) {
  const token = isConsentDesktop(context) && context.runtime.agentCliAutoUpdate().loaded?.token()
  return token ? { agentCliReceiptToken: token } : {}
}

// A project-scoped pairing gets what connecting needs, never the host's tabs, browser or control state.
function projectScopedStatus(
  status: RuntimeStatus,
  sharedRepoIds: readonly string[]
): RuntimeStatus {
  return {
    runtimeId: status.runtimeId,
    rendererGraphEpoch: status.rendererGraphEpoch,
    graphStatus: status.graphStatus,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: status.runtimeProtocolVersion,
    minCompatibleRuntimeClientVersion: status.minCompatibleRuntimeClientVersion,
    protocolVersion: status.protocolVersion,
    minCompatibleMobileVersion: status.minCompatibleMobileVersion,
    hostPlatform: status.hostPlatform,
    machineName: status.machineName,
    deviceScope: status.deviceScope,
    capabilities: status.capabilities?.filter((capability) =>
      PROJECT_SCOPED_RUNTIME_CAPABILITIES.has(capability)
    ),
    sharedRepoIds: [...sharedRepoIds]
  }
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
      const projects = projectScopeOf(context.callerScope)
      if (projects) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        return {
          ...projectScopedStatus(runtime.getStatus(), projects.repoIds),
          ...(pairedDeviceId ? { pairedDeviceId } : {}),
          appVersion
        }
      }
      // A workspace teammate reads the host as a paired client does, all but the update offer
      // (updates are the owner's); any other teammate, only what their Orca checks.
      const teammate = workspaceTeammateOf(context)
      const share = teammate ? undefined : botShareScopedView(context)?.['status.get']
      if (share) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        return share({ ...runtime.getStatus(), appVersion })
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

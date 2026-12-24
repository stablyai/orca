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
import {
  ensureBundledMobileWebBundleCheckedAsync,
  warmBundledMobileWebBundle
} from '../mobile-delivery/bundled-mobile-web-bundle'
import { warmGitBashAvailabilityWithin } from '../../../../pty/shell-startup/git-bash'
import { sessionTabsHideAllAgentSessions } from '../session-tabs/session-tab-agent-status-projection'
import {
  SESSION_TABS_FOLDER_LABELS_RUNTIME_CAPABILITY,
  SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export function receiptStatus(context: RpcContext) {
  const token = isConsentDesktop(context) && context.runtime.agentCliAutoUpdate().loaded?.token()
  return token ? { agentCliReceiptToken: token } : {}
}

function withoutTabFolders(status: RuntimeStatus): RuntimeStatus {
  return {
    ...status,
    capabilities: status.capabilities?.filter(
      (capability) =>
        capability !== SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY &&
        capability !== SESSION_TABS_FOLDER_LABELS_RUNTIME_CAPABILITY
    )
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
      // A workspace teammate reads the host as a paired client does, all but the update offer
      // (updates are the owner's) and tab groups (layout.setTabGroup refuses them, so their CLI
      // refuses --group before creating a tab); any other teammate, only what their Orca checks.
      const teammate = workspaceTeammateOf(context)
      const share = teammate ? undefined : botShareScopedView(context)?.['status.get']
      warmBundledMobileWebBundle()
      if (share) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        await ensureBundledMobileWebBundleCheckedAsync()
        return share({ ...runtime.getStatus(), appVersion })
      }
      // Bound friendly-name waiting below the CLI status timeout; slow lookup falls back to hostname, never host-down.
      // Hardware shares that bound; a slow first probe omits hostMachine until a later read.
      const [, hostMachine] = await Promise.all([
        runtime.machineNameReady(),
        readHostMachineWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
        warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
      ])
      const snapshot = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
      // A cached miss can expire while other providers answer.
      await ensureBundledMobileWebBundleCheckedAsync()
      const hostDescriptor = getPublishedHostDescriptor(runtime.getRuntimeId())
      return {
        ...(teammate ? withoutTabFolders(runtime.getStatus()) : runtime.getStatus()),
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

import { isConsentDesktop } from './agent-cli-consent-desktop'
import { SHARE_SCOPED } from '../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { defineMethod, type RpcContext } from '../../core'
import { agentCliAutoUpdate } from '../../../construction/runtime-agent-cli-auto-update'
import { getRemoteServerUpdaterSnapshot } from '../../../hosts/management/remote-server-updater'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { StatusGetParams } from '../../../../../shared/rpc-contract/host-management/status-params'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { HostStatusReply } from '#shared/rpc-contract/host-management/status-rpc-results'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  countActiveHostAgents,
  readRuntimeHostCapacity
} from '../../../hosts/platform-probe/runtime-host-capacity'
import { readHostMachineWithin } from '../../../hosts/platform-probe/runtime-host-machine'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../../../hosts/platform-probe/runtime-machine-name'
import { isActiveManagedAuthBlocked } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import { botShareScopedView } from '../../../../bots/team-share/bot-share-scoped-view'
import { workspaceTeammateOf } from '../../../../bots/team-share/agent-workspace-tracker'
import { actingShareScopeOf } from '../../../../bots/team-share/teammate-view-caller'
import {
  ensureBundledMobileWebBundleCheckedAsync,
  warmBundledMobileWebBundle
} from '../mobile-delivery/bundled-mobile-web-bundle'
import { warmGitBashAvailabilityWithin } from '../../../../pty/shell-startup/git-bash'
import { sessionTabsHideAllAgentSessions } from '../session-tabs/session-tab-agent-status-projection'

export function receiptStatus(context: RpcContext) {
  const token = isConsentDesktop(context) && agentCliAutoUpdate(context.runtime).loaded?.token()
  return token
    ? ({ agentCliReceiptToken: token } satisfies AddedReplyField<
        HostStatusReply,
        'agentCliReceiptToken'
      >)
    : {}
}

export const STATUS_METHODS = [
  defineMethod({
    name: 'status.get',
    permission: 'workspace',
    share: SHARE_SCOPED,
    // A targeted status is the server's own, so a server workspace gates on what that server supports.
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: StatusGetParams,
    handler: async (params, context): Promise<RpcResultByMethod['status.get']> => {
      const { runtime, pairedDeviceId, clientKind, clientCapabilities } = context
      // Why: a liveness probe needs only an answer; the full status is ~12 KB on every idle probe.
      if (params.probe === true) {
        return {
          runtimeId: runtime.getRuntimeId(),
          graphStatus: runtime.parts.window.getGraphStatus()
        } satisfies AddedReplyField<HostStatusReply, 'runtimeId' | 'graphStatus'>
      }
      // A workspace teammate reads the host as a paired client does, all but the update offer
      // (updates are the owner's); any other teammate, only what their Orca checks.
      const teammate = workspaceTeammateOf(context)
      const share = teammate ? undefined : botShareScopedView(context)?.['status.get']
      warmBundledMobileWebBundle()
      if (share) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
        await ensureBundledMobileWebBundleCheckedAsync()
        return share({ ...runtime.getStatus(), appVersion } satisfies AddedReplyField<
          HostStatusReply,
          'appVersion'
        >)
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
        ...runtime.getStatus(),
        ...receiptStatus(context),
        ...(hostDescriptor
          ? ({ hostDescriptor } satisfies AddedReplyField<HostStatusReply, 'hostDescriptor'>)
          : {}),
        ...(hostMachine
          ? ({ hostMachine } satisfies AddedReplyField<HostStatusReply, 'hostMachine'>)
          : {}),
        // Live load is the owner's, on his view of a teammate too, and waits for a managed sign-in.
        ...(actingShareScopeOf(context.callerScope) || isActiveManagedAuthBlocked()
          ? {}
          : ({
              hostCapacity: readRuntimeHostCapacity(
                countActiveHostAgents(runtime.getAgentStatusSnapshotFn?.() ?? [])
              )
            } satisfies AddedReplyField<HostStatusReply, 'hostCapacity'>)),
        ...(pairedDeviceId
          ? ({ pairedDeviceId } satisfies AddedReplyField<HostStatusReply, 'pairedDeviceId'>)
          : {}),
        // A phone holding a desktop pairing link sees no chats; this tells it why.
        ...(sessionTabsHideAllAgentSessions(clientKind, clientCapabilities)
          ? ({ agentSessionsHidden: true } satisfies AddedReplyField<
              HostStatusReply,
              'agentSessionsHidden'
            >)
          : {}),
        appVersion: snapshot.appVersion,
        ...(teammate
          ? {}
          : ({ remoteUpdateSupport: snapshot.support } satisfies AddedReplyField<
              HostStatusReply,
              'remoteUpdateSupport'
            >))
      } satisfies AddedReplyField<HostStatusReply, 'appVersion'>
    }
  })
]

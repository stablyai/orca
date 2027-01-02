import { isConsentDesktop } from './agent-cli-consent-desktop'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { defineMethod, type RpcContext } from '../../core'
import { hostIncarnationField } from '../../../hosts/runtime-status-fleet'
import { readHostResources } from '../../../hosts/host-resources'
import {
  runtimeGatewayPaused,
  runtimeWakeHolds
} from '../../../orchestration/federation/wake/runtime-host-wake-freeze'
import { agentCliAutoUpdate } from '../../../construction/runtime-agent-cli-auto-update'
import { getRemoteServerUpdaterSnapshot } from '../../../hosts/management/remote-server-updater'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { StatusGetParams } from '#shared/rpc-contract/host-management/status-params'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type {
  HostResourcesReply,
  HostStatusReply
} from '#shared/rpc-contract/host-management/status-rpc-results'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY } from '#shared/app-lifecycle/presence/desktop-client-presence'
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
import { isWorkerFleetOn } from '../../../orchestration/federation/worker-fleet-switch'
import { readOwnComputerUse } from '../../../hosts/host-computer-use'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

export function receiptStatus(context: RpcContext) {
  const token = isConsentDesktop(context) && agentCliAutoUpdate(context.runtime).loaded?.token()
  return token
    ? ({ agentCliReceiptToken: token } satisfies AddedReplyField<
        HostStatusReply,
        'agentCliReceiptToken'
      >)
    : {}
}

/** A teammate being at a desk says nothing about the owner, and only the owner pins side chats. */
const NOT_FOR_SHARES: ReadonlySet<string> = new Set([
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY
])

/** The host's status without what a share can't use. */
function hostStatusFor({
  runtime,
  callerScope
}: Pick<RpcContext, 'runtime' | 'callerScope'>): RuntimeStatus {
  const status = runtime.parts.host.getStatus()
  return callerScope?.kind === 'bot-share'
    ? {
        ...status,
        capabilities: status.capabilities?.filter((capability) => !NOT_FOR_SHARES.has(capability))
      }
    : status
}

export const STATUS_METHODS = [
  defineMethod({
    name: 'status.get',
    permission: 'workspace',
    share: SHARE_SCOPED,
    // A targeted status is the server's own, so a server workspace gates on what that server supports.
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: StatusGetParams,
    handler: async (params, context): Promise<RpcResultByMethod['status.get']> => {
      const {
        runtime,
        pairedDeviceId,
        clientKind,
        clientCapabilities,
        authenticatedCallerFingerprint
      } = context
      // Why: a liveness probe needs only an answer; the full status is ~12 KB on every idle probe.
      if (params.probe === true) {
        return {
          runtimeId: runtime.parts.host.getRuntimeId(),
          graphStatus: runtime.parts.window.getGraphStatus(),
          ...hostIncarnationField()
        } satisfies AddedReplyField<HostStatusReply, 'runtimeId' | 'graphStatus'>
      }
      // A workspace teammate reads the host as a paired client does, all but the update offer
      // (updates are the owner's); any other teammate, only what their Orca checks.
      const teammate = workspaceTeammateOf(context)
      const share = teammate ? undefined : botShareScopedView(context)?.['status.get']
      warmBundledMobileWebBundle()
      if (share) {
        const { appVersion } = await getRemoteServerUpdaterSnapshot(
          runtime.parts.host.getRuntimeId()
        )
        await ensureBundledMobileWebBundleCheckedAsync()
        return share({ ...hostStatusFor(context), appVersion } satisfies AddedReplyField<
          HostStatusReply,
          'appVersion'
        >)
      }
      // Why: the status bar polls host usage; it needs ~100 bytes, not the full status.
      if (params.resources === true) {
        const hostResources = await Promise.resolve()
          .then(() => readHostResources(runtime.parts.host.readWorktreeRoot()))
          .catch(() => null)
        return {
          runtimeId: runtime.parts.host.getRuntimeId(),
          machineName: runtime.parts.host.readMachineName(),
          ...(hostResources ? { hostResources } : {})
        } satisfies HostResourcesReply
      }
      // Bound friendly-name waiting below the CLI status timeout; slow lookup falls back to hostname, never host-down.
      // Hardware shares that bound; a slow first probe omits hostMachine until a later read.
      const [, hostMachine, , hostResources] = await Promise.all([
        runtime.parts.host.machineNameReady(),
        readHostMachineWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
        warmGitBashAvailabilityWithin(MACHINE_NAME_PUBLISH_WAIT_MS),
        // What placement may give new work here (arch §8.9); a failed read leaves it out.
        Promise.resolve()
          .then(() => readHostResources(runtime.parts.host.readWorktreeRoot()))
          .catch(() => null)
      ])
      const snapshot = await getRemoteServerUpdaterSnapshot(runtime.parts.host.getRuntimeId())
      // A cached miss can expire while other providers answer.
      await ensureBundledMobileWebBundleCheckedAsync()
      const hostDescriptor = getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())
      // What a coordinator may require of this host; only said while the worker fleet is on.
      const hostComputerUse = isWorkerFleetOn(runtime)
        ? await readOwnComputerUse(() => runtime.parts.host.requireStore().getSettings())
        : null
      return {
        ...hostStatusFor(context),
        ...hostIncarnationField(),
        ...receiptStatus(context),
        ...(hostDescriptor
          ? ({ hostDescriptor } satisfies AddedReplyField<HostStatusReply, 'hostDescriptor'>)
          : {}),
        ...(hostMachine
          ? ({ hostMachine } satisfies AddedReplyField<HostStatusReply, 'hostMachine'>)
          : {}),
        ...(hostResources
          ? ({ hostResources } satisfies AddedReplyField<HostStatusReply, 'hostResources'>)
          : {}),
        ...(hostComputerUse
          ? ({ hostComputerUse } satisfies AddedReplyField<HostStatusReply, 'hostComputerUse'>)
          : {}),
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
        ...wakeHoldsField(runtime, authenticatedCallerFingerprint),
        ...(runtimeGatewayPaused(runtime) ? { gatewayPaused: true } : {}),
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

/** Work this host froze after a sleep, for its homes to answer; absent when none is held. */
function wakeHoldsField(
  runtime: Parameters<typeof runtimeWakeHolds>[0],
  caller: string | undefined
) {
  const wakeHolds = runtimeWakeHolds(runtime, caller)
  return wakeHolds.length > 0 ? { wakeHolds } : {}
}

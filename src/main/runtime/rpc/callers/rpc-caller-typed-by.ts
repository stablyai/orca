import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { ConnectorCloud } from '../../../connector-cloud/connector-cloud'
import type { DeviceSelfRpcContext, RpcContext } from '../core'
import { isAgentRpcCaller, type RpcCallerIdentity } from './rpc-caller-identity'
import { denyRpcMethodForCaller, type RpcCallerScope } from './rpc-caller-scope'
import {
  actingShareScopeOf,
  isOwnersView,
  viewerDeviceOfView
} from '../../../bots/team-share/teammate-view-caller'
import type { BotShareRoles } from '../../../bots/team-share/bot-share-roles'

/** Where a message was typed, from the transport alone; unknown callers stamp nothing. A paired
 *  device keeps the account it claims as of now (a desktop's from its own connection; a phone's from
 *  the desktop behind it), so a later sign-in never renames a message already sent. `own` is decided
 *  here, against the host's account at send; with nothing to compare, only a paired device on the
 *  owner's view of a teammate's workspace is his. */
export function typedByOf(context: {
  caller?: RpcCallerIdentity | undefined
  callerScope?: RpcCallerScope | undefined
  clientKind?: RpcContext['clientKind']
  deviceSelf?: Pick<DeviceSelfRpcContext, 'orcaAccount'> | undefined
  runtime: {
    parts: {
      host: Pick<RuntimeHostPart, 'pairedDeviceAccount'>
      bots: {
        getConnectorCloud?: () => Pick<ConnectorCloud, 'signedInAccount'> | null
        records?: { shareRoles?: Pick<BotShareRoles, 'marksAuthors'> }
      }
    }
  }
}): AgentJournalTypedBy | undefined {
  const { caller } = context
  const ownersView = isOwnersView(context.callerScope)
  const viewer =
    ownersView && caller?.kind === 'paired-device' ? viewerDeviceOfView(caller.deviceId) : null
  // Only this computer's own window types as the host, in a teammate's workspace too.
  if (caller?.kind === 'desktop' || (ownersView && !viewer)) {
    return { by: 'host' }
  }
  if (caller?.kind === 'local-cli') {
    return { by: 'agent', mcpTools: true }
  }
  if (caller?.kind !== 'paired-device') {
    return undefined
  }
  const connectionClaim =
    context.clientKind === 'mobile' ? undefined : (context.deviceSelf?.orcaAccount() ?? null)
  const deviceId = viewer ?? caller.deviceId
  const claim = context.runtime.parts.host.pairedDeviceAccount(deviceId, connectionClaim)
  // Null when signed out, and in `orca serve`: nothing to compare with, so no message is another's.
  const hostAccountId = claim
    ? (context.runtime.parts.bots.getConnectorCloud?.()?.signedInAccount() ?? null)
    : null
  const own =
    claim && hostAccountId ? { own: claim.id === hostAccountId } : viewer ? { own: true } : {}
  const share = actingShareScopeOf(context.callerScope)
  const ofTeam = share && context.runtime.parts.bots.records?.shareRoles?.marksAuthors(share.botId)
  const mark = ofTeam ? { share: true as const } : {}
  // A device's account claim is not authority to spend the host's MCP credentials.
  const scope = context.callerScope
  const access = {
    ...own,
    ...(scope &&
    scope.kind !== 'bot-share' &&
    !denyRpcMethodForCaller(scope, 'agentSession.mcpAppCallTool', 'workspace', 'not-shared')
      ? { mcpTools: true as const }
      : {})
  }
  // An agent's CLI over a device's pairing is still that device's: whom it acts for reads it.
  if (isAgentRpcCaller(caller)) {
    return { by: 'agent', deviceId, ...access, ...mark }
  }
  if (!claim) {
    return { by: 'device', deviceId, ...access }
  }
  return {
    by: 'device',
    deviceId,
    ...(claim.name ? { account: claim.name } : {}),
    accountId: claim.id,
    ...access,
    ...(claim.computer ? { computer: claim.computer } : {}),
    ...(claim.phone ? { phone: claim.phone } : {}),
    ...mark
  }
}

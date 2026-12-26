// Which bot changes an agent's CLI may not make; the owner's Orca and phone make them all.
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { teamSharingOn } from '../../../../../bots/team-share/team-sharing-switch'

const SHARING_OFF = 'Sharing with teammates is not on for this Orca account.'

/** Buttons in the owner's Orca; an agent's CLI never presses them. */
export function ownerOnly(context: RpcContext, refusal: string): void {
  if (isAgentRpcCaller(context.caller)) {
    throw new InvalidArgumentError(refusal)
  }
}

/** Refuses team-sharing RPCs while the account's team-sharing switch is off. */
export function requireTeamSharing(): void {
  if (!teamSharingOn()) {
    throw new InvalidArgumentError(SHARING_OFF)
  }
}

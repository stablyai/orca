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

export const GITHUB_CHOICE_OWNER_ONLY =
  "Only the bot's owner changes its GitHub repositories or connection, in their own Orca."

/** The owner's own Orca, phone or paired computer: never an agent's CLI, nor a teammate the bot is
 *  shared with (the owner's window viewing a teammate's workspace is still the owner). */
export function ownerDevicesOnly(
  context: Pick<RpcContext, 'caller' | 'callerScope'>,
  refusal: string
): void {
  const scope = context.callerScope
  if (
    isAgentRpcCaller(context.caller) ||
    (scope?.kind === 'bot-share' && scope.viewedBy !== 'owner')
  ) {
    throw new InvalidArgumentError(refusal)
  }
}

/** Refuses team-sharing RPCs while the account's team-sharing switch is off. */
export function requireTeamSharing(): void {
  if (!teamSharingOn()) {
    throw new InvalidArgumentError(SHARING_OFF)
  }
}

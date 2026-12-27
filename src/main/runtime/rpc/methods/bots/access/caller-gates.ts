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

/**
 * Allows the owner's Desktop or local owner CLI (when not inside a worker, chat, bot, peer,
 * teammate, mobile, plugin, or paired-agent CLI session) to manage quota-pool config and resets.
 */
export function ownerConfigOrResetAllowed(
  context: RpcContext,
  refusal: string,
  options?: { botToken?: string }
): void {
  if (context.plugin !== undefined) {
    throw new InvalidArgumentError(refusal)
  }
  if (context.callerScope !== undefined && context.callerScope.kind !== 'owner') {
    throw new InvalidArgumentError(refusal)
  }
  if (context.orchestrationCaller !== undefined) {
    throw new InvalidArgumentError(refusal)
  }
  if (options?.botToken) {
    throw new InvalidArgumentError(refusal)
  }
  if (context.caller?.kind === 'paired-device' && context.caller.agent === true) {
    throw new InvalidArgumentError(refusal)
  }
}

/** Refuses team-sharing RPCs while the account's team-sharing switch is off. */
export function requireTeamSharing(): void {
  if (!teamSharingOn()) {
    throw new InvalidArgumentError(SHARING_OFF)
  }
}

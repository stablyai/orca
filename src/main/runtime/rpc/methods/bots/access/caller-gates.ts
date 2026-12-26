// Which bot changes an agent's CLI may not make; the owner's Orca and phone make them all.
import { InvalidArgumentError, type RpcContext } from '../../../core'
import type { Bot } from '#shared/bot-types'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { isAgentRpcCaller, isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { teamSharingOn } from '../../../../../bots/team-share/team-sharing-switch'

const SHARING_OFF = 'Sharing with teammates is not on for this Orca account.'

/** Buttons in the owner's Orca; an agent's CLI never presses them. */
export function ownerOnly(context: RpcContext, refusal: string): void {
  if (isAgentRpcCaller(context.caller)) {
    throw new InvalidArgumentError(refusal)
  }
}

export function canManageSharedSpecialty(context: RpcContext): boolean {
  return isPersonRpcCaller(context) && !context.orchestrationCaller && !botShareScopeOf(context)
}

/** Keep the owner's setting out of agent replies. Paired rosters have their own access check. */
export function botRecordForCaller(bot: Bot, context: RpcContext): Bot {
  if (
    (bot.sharedSpecialty === undefined && bot.sharedSpecialtyRevision === undefined) ||
    canManageSharedSpecialty(context)
  ) {
    return bot
  }
  const { sharedSpecialty: _specialty, sharedSpecialtyRevision: _revision, ...record } = bot
  return record
}

/** Refuses team-sharing RPCs while the account's team-sharing switch is off. */
export function requireTeamSharing(): void {
  if (!teamSharingOn()) {
    throw new InvalidArgumentError(SHARING_OFF)
  }
}

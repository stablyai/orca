// Which bot changes an agent's CLI may not make; the owner's Orca and phone make them all.
import { InvalidArgumentError, type RpcContext } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import type { BotItemOwnerActor } from '../../../bots/bot-items-input'

/** Buttons in the owner's Orca; an agent's CLI never presses them. */
export function ownerOnly(context: RpcContext, refusal: string): void {
  if (isAgentRpcCaller(context.caller)) {
    throw new InvalidArgumentError(refusal)
  }
}

/** The fields a local CLI may set when the owner opted into CLI bot creation. Everything else on
 *  `bots.create` is the owner's: a launch, a permission mode, an accepted card or share link, a hand-over. */
export const LOCAL_CLI_BOT_CREATE_KEYS = [
  'name',
  'agent',
  'seed',
  'handOff',
  'avatar',
  'avatarColor',
  'avatarOutfit',
  'fromTemplate',
  'templateNameShown'
] as const

const LOCAL_CLI_BOT_CREATE_KEY_SET: ReadonlySet<string> = new Set(LOCAL_CLI_BOT_CREATE_KEYS)

/**
 * `bots.create`'s caller check. The owner's window and phone create a bot outright; an agent's CLI only
 * proposes one (`bots.createOffer`), unless the owner opted in on this host and the call is this
 * machine's own socket — a paired CLI stays an agent's. Even then the call may only set
 * `LOCAL_CLI_BOT_CREATE_KEYS`, so no CLI can hand itself a launch, a permission mode, or an accepted card.
 */
export function botCreateCaller(
  context: RpcContext,
  params: Record<string, unknown>,
  optedIn: boolean
): void {
  if (!isAgentRpcCaller(context.caller)) {
    return
  }
  const refusal =
    'A bot can’t create a bot. Propose one with `orca bot create --offer`; your owner creates it from the card.'
  if (!optedIn || context.caller?.kind !== 'local-cli') {
    throw new InvalidArgumentError(refusal)
  }
  const beyondOwner = Object.keys(params).filter(
    (key) => params[key] !== undefined && !LOCAL_CLI_BOT_CREATE_KEY_SET.has(key)
  )
  if (beyondOwner.length > 0) {
    throw new InvalidArgumentError(
      `Only your owner sets ${beyondOwner.map((key) => `\`${key}\``).join(', ')} on a new bot, in Orca.`
    )
  }
}

export function botItemOwnerActor(context: RpcContext): BotItemOwnerActor {
  ownerOnly(context, 'Only your owner changes items this way, in Orca.')
  context.runtime.bots.assertEnabled()
  return context.pairedDeviceId
    ? { kind: 'owner', device: context.pairedDeviceId }
    : { kind: 'owner' }
}

// The runtime's bot hosts ship with the bot subsystems: a profile without bots or group rooms
// loads none of them, and every hook here is a no-op until they load.
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { StructuredMailOwner } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import {
  loadBotSubsystems,
  loadedBotSubsystems,
  whenBotSubsystemsLoaded,
  type BotSubsystemsModule
} from './bot-subsystems-slot'

/** Each install runs now when the bot subsystems are loaded, else as they load; none after the quit. */
export function botHostInstaller(isQuitting: () => boolean) {
  return (install: (bots: BotSubsystemsModule) => void): void =>
    whenBotSubsystemsLoaded((bots) => {
      if (!isQuitting()) {
        install(bots)
      }
    })
}

/** Without the bot subsystems there are no local group rooms to own. */
export function localBotGroupsForOwnership(runtime: OrcaRuntimeService) {
  return loadedBotSubsystems()?.listLocalBotGroupsForOwnership(runtime) ?? []
}

/** Group homes load the bot subsystems before the runtime, so without them no room vouches. */
export function assertBotGroupQueuedMessage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): void {
  const bots = loadedBotSubsystems()
  if (bots) {
    bots.assertBotGroupQueuedMessageAllowed(runtime, sessionId, messageId)
  } else if (isBotGroupMemberSession(sessionId)) {
    throw new Error('This group request can no longer be verified.')
  }
}

/** Bot rules for bot chats' mail; until the bot subsystems load there are none, so all mail passes. */
export function lazyBotMailOwner(runtime: OrcaRuntimeService): StructuredMailOwner {
  let owner: StructuredMailOwner | null = null
  const current = () => (owner ??= loadedBotSubsystems()?.botMailOwner(runtime) ?? null)
  return {
    mailHeld: (sessionId) => current()?.mailHeld(sessionId) ?? false,
    beforeSend: (input) => current()?.beforeSend(input),
    narrowBatch: (sessionId, messages) =>
      current()?.narrowBatch(sessionId, messages) ?? { messages, ended: [] }
  }
}

/** A remote member's answer reached a room; it stays unread in the database until the room takes it. */
export function takeBotGroupRoomMail(
  runtime: OrcaRuntimeService,
  groupId: string,
  isQuitting: () => boolean
): void {
  const take = (bots: BotSubsystemsModule) =>
    bots.remoteRoomMailArrived(bots.runtimeBotGroups(runtime), groupId)
  const loaded = loadedBotSubsystems()
  if (loaded) {
    take(loaded)
    return
  }
  void loadBotSubsystems()
    .then((bots) => {
      if (!isQuitting()) {
        take(bots)
      }
    })
    .catch((error: unknown) => console.warn('[bot-groups] could not take room mail', error))
}

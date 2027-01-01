// How this computer names a server it takes asks from: a paired server by its catalog name, and a
// shared agent's host as its owner's computer (as the sidebar names it), with the agent kept apart.
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { BOT_TEAMMATE_FALLBACK_NAME, botShareAskerOf } from '#shared/bots/chats/bot-home-of'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import type { OrchestrationWorkerServer } from '../environment-transport'

type PairedServerLabel = { name: string; sharedAgentName?: string }

export function pairedServerLabel(
  server: Pick<OrchestrationWorkerServer, 'environmentId' | 'name' | 'sharedHost'>
): PairedServerLabel {
  const shared = server.sharedHost ? sharedHostKey(server.environmentId) : null
  if (!shared) {
    return { name: server.name }
  }
  const owner = toSafeDisplayLine(shared.ownerName ?? '')
  return { name: owner ? `${owner}’s computer` : server.name, sharedAgentName: server.name }
}

/** Whoever shared the agent of a shared host, as the asker of what comes from there. Their account is
 *  not known here, so the share names them. */
export function sharedHostOwner(environmentId: string): BotRequestPerson {
  return {
    ...botShareAskerOf({}, environmentId),
    name:
      toSafeDisplayLine(sharedHostKey(environmentId)?.ownerName ?? '') ||
      BOT_TEAMMATE_FALLBACK_NAME,
    relayed: true,
    asked: true
  }
}

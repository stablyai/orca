import type { SharedBotPhoneRequest } from '../../../../src/shared/bots/sharing/bot-share-phone'
import type { SharedBotHostView } from '../../../../src/shared/bots/shared-with-me/shared-bot-hosts'
import { watchPhoneSharedAgents } from '../../bots/shared-agents/phone-shared-agent-watch'
import { phoneSharedAgents } from '../../bots/shared-agents/phone-shared-agents'
import { routeSharedAgentCalls } from '../../bots/shared-agents/shared-agent-call-routing'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** Reads a computer's shares again: on each connect, and on each of Home's bots reads of it. */
export function followSharedAgents(hostId: string, client: RpcClient): void {
  void phoneSharedAgents().syncComputer(hostId, client)
}

export function watchSharedAgents(
  hostId: string,
  onViews: (views: SharedBotHostView[]) => void
): () => void {
  return phoneSharedAgents().watch(hostId, onViews)
}

export function watchShareRequests(
  hostId: string,
  onRequests: (requests: readonly SharedBotPhoneRequest[]) => void
): () => void {
  const agents = phoneSharedAgents()
  return watchPhoneSharedAgents(agents, () => agents.requests(hostId), onRequests)
}

export function answerShareRequest(
  hostId: string,
  shareId: string,
  accept: boolean
): Promise<boolean> {
  return phoneSharedAgents().answerRequest(hostId, shareId, accept)
}

/** `client` with calls to an agent shared with this computer sent over the phone's own link to it. */
export function sharedAgentClient(hostId: string, client: RpcClient): RpcClient {
  return routeSharedAgentCalls(client, hostId, phoneSharedAgents())
}

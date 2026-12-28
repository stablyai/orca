import {
  SharedBotPhoneRequest,
  type SharedBotPhoneRequest as ShareRequest
} from '../../../../src/shared/bots/sharing/bot-share-phone'
import type { SharedBotHostView } from '../../../../src/shared/bots/shared-with-me/shared-bot-hosts'
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import type { BridgeRpcClient } from '../../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import {
  BRIDGE_SHARED_AGENTS_VERB,
  SHARED_AGENTS_WATCH_METHOD,
  type sharedAgentsParamsSchema,
  sharedAgentsResultSchema,
  sharedAgentsWatchEventSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-shared-agents-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type * as z from 'zod'

// The phone keeps the keys to shared agents; a page asks through each computer's own bridge.
async function ask(
  hostId: string,
  params: z.infer<typeof sharedAgentsParamsSchema>
): Promise<boolean> {
  const client = readPageComputers()?.clientOf(hostId)
  if (!client) {
    return false
  }
  const reply = await client.callNativeVerb(BRIDGE_SHARED_AGENTS_VERB, params).catch(() => null)
  return sharedAgentsResultSchema.safeParse(reply?.result).data?.sent === true
}

function watch(
  hostId: string,
  onEvent: (event: z.infer<typeof sharedAgentsWatchEventSchema>) => void
): () => void {
  const computers = readPageComputers()
  if (computers === null) {
    return () => {}
  }
  let bound: BridgeRpcClient | null = null
  let stop = (): void => {}
  const bind = (): void => {
    const client = computers.clientOf(hostId)
    if (client === bound) {
      return
    }
    stop()
    bound = client
    stop =
      client?.subscribe(SHARED_AGENTS_WATCH_METHOD, {}, (data) => {
        const event = sharedAgentsWatchEventSchema.safeParse(data).data
        if (event) {
          onEvent(event)
        }
      }) ?? (() => {})
  }
  bind()
  const stopClients = computers.onClients((moved) => {
    if (moved === hostId) {
      bind()
    }
  })
  return () => {
    stopClients()
    stop()
  }
}

export function followSharedAgents(hostId: string, _client: RpcClient): void {
  void ask(hostId, { action: 'follow' })
}

export function watchSharedAgents(
  hostId: string,
  onViews: (views: SharedBotHostView[]) => void
): () => void {
  return watch(hostId, ({ hosts }) => onViews(hosts))
}

export function watchShareRequests(
  hostId: string,
  onRequests: (requests: readonly ShareRequest[]) => void
): () => void {
  return watch(hostId, ({ requests = [] }) =>
    // One request this page can't read leaves the others.
    onRequests(requests.flatMap((request) => SharedBotPhoneRequest.safeParse(request).data ?? []))
  )
}

export function answerShareRequest(
  hostId: string,
  shareId: string,
  accept: boolean
): Promise<boolean> {
  return ask(hostId, { action: 'answer', shareId, accept })
}

/** The shell routes these calls itself, so the page's client already reaches the agent. */
export function sharedAgentClient(_hostId: string, client: RpcClient): RpcClient {
  return client
}

// Projects stored Feishu/Lark credentials plus live WS/REST/state snapshots into UI runtime rows.
import type { LarkCredentialStore } from './lark-credential-store'
import type { LarkAppRuntimeState } from './lark-host-service-types'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'
import type { ConnectorLarkStreamingState } from '../../shared/connector-bot-lark-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'

export async function listLarkAppStates(
  host: {
    credentialStore: LarkCredentialStore
    stateStore: LarkStateStore
    wsManager: LarkWsManager
    router: LarkRouter
  },
  clients: ReadonlyMap<string, LarkRestClient>,
  botId?: string,
  links: readonly ExternalConversationLink[] = [],
  streaming: ReadonlyMap<string, ConnectorLarkStreamingState> = new Map()
): Promise<LarkAppRuntimeState[]> {
  const stored = botId
    ? await host.credentialStore.getAppsForBot(botId)
    : await host.credentialStore.listApps()
  return stored.map(({ appSecret: _s, updatedAt: _u, installationId: _i, ...meta }) => {
    const last = host.stateStore.getLastInboundMessageAt(meta.appId)
    const wsState = host.wsManager.getConnectionState(meta.appId)
    const wsFailureReason =
      wsState === 'failed' ? host.wsManager.getFailureReason(meta.appId) : undefined
    const reviews = host.stateStore.listReviews(meta.appId)
    const latestLink = links
      .filter(
        (link) =>
          link.source === 'lark' &&
          link.externalId.startsWith(`${meta.appId}:`) &&
          (!meta.botId || !link.bot || link.bot.botId === meta.botId)
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    const streamState = streaming.get(meta.appId)
    return {
      ...meta,
      wsState,
      ...(wsFailureReason ? { wsFailureReason } : {}),
      wsHistory: host.wsManager.getConnectionHistory(meta.appId),
      apiErrors: clients.get(meta.appId)?.lastErrors() ?? [],
      ...(!meta.ownerOpenId ? { pairingCode: host.router.ensurePairingCode(meta.appId) } : {}),
      ...(last !== undefined ? { lastInboundMessageAt: last } : {}),
      ...(latestLink ? { chatSessionId: latestLink.sessionId } : {}),
      ...(reviews.length > 0
        ? {
            review: {
              count: reviews.length,
              retryable: reviews.filter((entry) => entry.status === 'retryable').length
            }
          }
        : {}),
      ...(streamState ? { streaming: streamState } : {})
    }
  })
}

/** Projects one Lark host's app states, attaching the newest linked chat and live streaming state. */
export async function listLarkHostAppStates(
  host: Parameters<typeof listLarkAppStates>[0],
  clients: ReadonlyMap<string, LarkRestClient>,
  seam: { linksForSource?: (source: 'lark') => readonly ExternalConversationLink[] } | null,
  streaming: ReadonlyMap<string, ConnectorLarkStreamingState>,
  botId?: string
): Promise<LarkAppRuntimeState[]> {
  return listLarkAppStates(host, clients, botId, seam?.linksForSource?.('lark') ?? [], streaming)
}

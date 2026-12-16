import type {
  ConnectorWeComBotStatus,
  WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
import type { WeComBotCredential } from './wecom-credential-store'
import type { WeComWsClient } from './wecom-ws-client'
import type { WeComRouter } from './wecom-router'

export type LiveBot = {
  credential: WeComBotCredential
  client: WeComWsClient
  connectionState: ConnectorWeComBotStatus['connectionState']
  failureReason?: WeComFailureReason
  lastInboundMessageAt?: number
}

export function weComStatus(
  stored: WeComBotCredential[],
  active: ReadonlyMap<string, LiveBot>,
  router: WeComRouter
): ConnectorWeComBotStatus[] {
  return stored.map(
    ({
      pendingRemoval: _pendingRemoval,
      receipts: _receipts,
      jobs: _jobs,
      secret: _secret,
      updatedAt: _updatedAt,
      installationId: _id,
      ...meta
    }) => {
      const live = active.get(meta.wecomBotId)
      return {
        ...meta,
        connectionState: live?.connectionState ?? 'disconnected',
        ...(live?.failureReason ? { failureReason: live.failureReason } : {}),
        // The only way to become the owner is this code, so it is minted whenever none is paired.
        ...(!meta.ownerWecomUserId
          ? {
              pairingCode: router.ensurePairingCode(meta.wecomBotId),
              pairingCodeTtlMs: router.pairingCodes.remainingMs(meta.wecomBotId)
            }
          : {}),
        ...(live?.lastInboundMessageAt !== undefined
          ? { lastInboundMessageAt: live.lastInboundMessageAt }
          : {})
      }
    }
  )
}

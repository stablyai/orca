// What the host keeps per Feishu/Lark app: its live state for the connector cards, and an update that
// keeps the app cache in step with the saved credential.
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'
import type { LarkAppRuntimeState } from './lark-host-service-types'

type AppRecordsHost = {
  credentialStore: LarkCredentialStore
  stateStore: LarkStateStore
  wsManager: LarkWsManager
  router: LarkRouter
  clients: ReadonlyMap<string, LarkRestClient>
  appsCache: Map<string, LarkAppCredential>
  deps: { onStateChanged?: () => void }
}

export async function listLarkAppStates(
  host: AppRecordsHost,
  botId?: string
): Promise<LarkAppRuntimeState[]> {
  const stored = botId
    ? await host.credentialStore.getAppsForBot(botId)
    : await host.credentialStore.listApps()
  return stored.map(({ appSecret: _s, updatedAt: _u, installationId: _i, ...meta }) => {
    const last = host.stateStore.getLastInboundMessageAt(meta.appId)
    const wsState = host.wsManager.getConnectionState(meta.appId)
    const wsFailureReason =
      wsState === 'failed' ? host.wsManager.getFailureReason(meta.appId) : undefined
    return {
      ...meta,
      wsState,
      ...(wsFailureReason ? { wsFailureReason } : {}),
      wsHistory: host.wsManager.getConnectionHistory(meta.appId),
      apiErrors: host.clients.get(meta.appId)?.lastErrors() ?? [],
      ...(!meta.ownerOpenId ? { pairingCode: host.router.ensurePairingCode(meta.appId) } : {}),
      ...(last !== undefined ? { lastInboundMessageAt: last } : {})
    }
  })
}

/** Saves a patch only when the live credential still matches `expected`, then mirrors it in the cache. */
export async function updateLarkAppMetadata(
  host: AppRecordsHost,
  appId: string,
  patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
  expected?: (existing: LarkAppCredential) => boolean
): Promise<LarkAppCredential | null> {
  const updated = await host.credentialStore.updateApp(appId, patch, expected)
  if (updated) {
    const cached = host.appsCache.get(appId)
    if (cached && (!expected || expected(cached))) {
      host.appsCache.set(appId, updated)
    }
    host.deps.onStateChanged?.()
  }
  return updated
}

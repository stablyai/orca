// Projects stored Feishu/Lark credentials plus live WS/REST/state snapshots into UI runtime rows.
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkAppRuntimeState } from './lark-host-service-types'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000

export async function forgetLarkBotApps(params: {
  botId: string
  appsCache: ReadonlyMap<string, LarkAppCredential>
  credentialStore: LarkCredentialStore
  stateStore: LarkStateStore
  teardownApp: (appId: string) => void
  onStateChanged?: () => void
}): Promise<string[]> {
  const { botId, appsCache, credentialStore, stateStore, teardownApp, onStateChanged } = params
  const activeIds = [...appsCache.values()].filter((e) => e.botId === botId).map((e) => e.appId)
  activeIds.forEach((appId) => teardownApp(appId))
  let storedIds: string[] = []
  try {
    storedIds = await credentialStore.deleteAppsForBot(botId)
  } finally {
    for (const appId of new Set([...activeIds, ...storedIds])) {
      teardownApp(appId)
      stateStore.purgeApp(appId)
    }
    onStateChanged?.()
  }
  return [...new Set([...activeIds, ...storedIds])]
}

export function clearLarkConnectRetry(
  timers: Map<string, ReturnType<typeof setTimeout>>,
  appId: string
): void {
  clearTimeout(timers.get(appId))
  timers.delete(appId)
}

export function scheduleLarkConnectRetry(params: {
  timers: Map<string, ReturnType<typeof setTimeout>>
  attempts: Map<string, number>
  appId: string
  baseMs?: number
  onFire: () => void
}): void {
  const { timers, attempts, appId, baseMs, onFire } = params
  clearLarkConnectRetry(timers, appId)
  const attempt = attempts.get(appId) ?? 0
  attempts.set(appId, attempt + 1)
  const delayMs = Math.min(CONNECT_RETRY_MAX_MS, (baseMs ?? CONNECT_RETRY_BASE_MS) * 2 ** attempt)
  const timer = setTimeout(() => {
    timers.delete(appId)
    onFire()
  }, delayMs)
  timer.unref?.()
  timers.set(appId, timer)
}

export async function listLarkAppStates(
  host: {
    credentialStore: LarkCredentialStore
    stateStore: LarkStateStore
    wsManager: LarkWsManager
    router: LarkRouter
  },
  clients: ReadonlyMap<string, LarkRestClient>,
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
      apiErrors: clients.get(meta.appId)?.lastErrors() ?? [],
      ...(!meta.ownerOpenId ? { pairingCode: host.router.ensurePairingCode(meta.appId) } : {}),
      ...(last !== undefined ? { lastInboundMessageAt: last } : {})
    }
  })
}

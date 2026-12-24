// Projects stored Feishu/Lark credentials plus live WS/REST/state snapshots into UI runtime rows.
import { botLarkServiceName } from '../../shared/bot-types'
import type { LarkCredentialStore } from './lark-credential-store'
import type { LarkAppRuntimeState } from './lark-host-service-types'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'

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
    const wsFailureDetail =
      wsState === 'failed' ? host.wsManager.getFailureDetail(meta.appId) : undefined
    return {
      ...meta,
      wsState,
      ...(wsFailureReason ? { wsFailureReason } : {}),
      ...(wsFailureDetail ? { wsFailureDetail } : {}),
      wsHistory: host.wsManager.getConnectionHistory(meta.appId),
      apiErrors: clients.get(meta.appId)?.lastErrors() ?? [],
      ...(!meta.ownerOpenId ? { pairingCode: host.router.ensurePairingCode(meta.appId) } : {}),
      ...(last !== undefined ? { lastInboundMessageAt: last } : {})
    }
  })
}

/** Why an app is dead, from the state its connector card shows; null while it works or reconnects. */
export function larkProblem(live: LarkAppRuntimeState | undefined): string | null {
  if (live?.wsState === 'failed') {
    const service = botLarkServiceName(live)
    return live.wsFailureReason === 'auth_error'
      ? `${service} rejected the saved credentials. Ask your owner to update them under Connectors → ${service}.`
      : (live.wsFailureDetail ?? `${service} is disconnected; Orca keeps retrying.`)
  }
  return live && live.wsState !== 'disconnected'
    ? null
    : 'Feishu / Lark connection is starting or offline.'
}

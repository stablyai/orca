// Resolves and validates the paired, connected Feishu / Lark owner DM app for a Bot.
import type { Bot } from '../../shared/bot-types'
import { LARK_APP_ID_PATTERN, type LarkRegion } from '../../shared/connector-bot-lark-contract'
import type { ContinueInConnectorRuntime } from '../local-connectors/continue-in-connector-contract'
import type { LarkHostService } from './lark-host-service'
import { parseLarkConversationExternalId, parseLarkOwnerOpenIdContainer } from './lark-message-text'

export type LarkContinueHost = Pick<
  LarkHostService,
  'ownerPlace' | 'getRestClient' | 'wsManager' | 'stateStore' | 'bridge' | 'repliesFilled'
> &
  Partial<Pick<LarkHostService, 'credentialStore'>>

function isLarkContinueHost(value: unknown): value is LarkContinueHost {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'ownerPlace' in value &&
    typeof value.ownerPlace === 'function' &&
    'getRestClient' in value &&
    typeof value.getRestClient === 'function' &&
    'stateStore' in value &&
    'wsManager' in value
  )
}

export async function resolveLarkHost(
  runtime: ContinueInConnectorRuntime
): Promise<LarkContinueHost | null> {
  if (isLarkContinueHost(runtime.larkHost)) {
    return runtime.larkHost
  }
  const started = await runtime.larkHostLifecycle?.startIfConfigured().catch(() => null)
  return isLarkContinueHost(started) ? started : null
}

function channelLabelForRegion(region?: LarkRegion): string {
  return region === 'lark' ? 'Lark' : 'Feishu'
}

export async function resolveConnectedLarkOwner(
  bot: Bot,
  runtime: ContinueInConnectorRuntime,
  requestedAppId?: string
) {
  const host = await resolveLarkHost(runtime)
  if (!host) {
    return { ok: false as const, reason: 'Feishu / Lark connector is not configured or started.' }
  }

  if (requestedAppId !== undefined) {
    if (!LARK_APP_ID_PATTERN.test(requestedAppId)) {
      return { ok: false as const, reason: `Invalid Feishu / Lark app ID: ${requestedAppId}.` }
    }
    const apps = host.credentialStore
      ? await host.credentialStore.getAppsForBot(bot.id).catch(() => [])
      : []
    const app = apps.find((entry) => entry.appId === requestedAppId && entry.botId === bot.id)
    if (!app) {
      return {
        ok: false as const,
        reason: `App ${requestedAppId} does not belong to ${bot.name} or is not configured.`
      }
    }
    const label = channelLabelForRegion(app.region)
    if (!app.ownerOpenId) {
      return {
        ok: false as const,
        reason: `${label} app ${requestedAppId} has not completed owner DM pairing yet.`
      }
    }
    const client = host.getRestClient(app.appId)
    if (!client || host.wsManager.getConnectionState(app.appId) !== 'connected') {
      return {
        ok: false as const,
        reason: `${label} app ${requestedAppId} is not connected.`
      }
    }
    const lastActivityAt =
      host.stateStore.listSeenPeople(app.appId).find((person) => person.openId === app.ownerOpenId)
        ?.lastSeenAt ?? 0
    return {
      ok: true as const,
      host,
      appId: app.appId,
      region: app.region,
      ownerOpenId: app.ownerOpenId,
      lastActivityAt,
      client
    }
  }

  // When no explicit appId is requested, pick the most recently active paired & connected app of this bot.
  if (host.credentialStore) {
    const apps = await host.credentialStore.getAppsForBot(bot.id).catch(() => [])
    let best: {
      appId: string
      region: LarkRegion
      ownerOpenId: string
      lastActivityAt: number
      client: NonNullable<ReturnType<LarkContinueHost['getRestClient']>>
    } | null = null
    for (const app of apps) {
      if (app.botId !== bot.id || !app.ownerOpenId) {
        continue
      }
      const client = host.getRestClient(app.appId)
      if (!client || host.wsManager.getConnectionState(app.appId) !== 'connected') {
        continue
      }
      const lastActivityAt =
        host.stateStore
          .listSeenPeople(app.appId)
          .find((person) => person.openId === app.ownerOpenId)?.lastSeenAt ?? 0
      if (!best || lastActivityAt > best.lastActivityAt) {
        best = {
          appId: app.appId,
          region: app.region,
          ownerOpenId: app.ownerOpenId,
          lastActivityAt,
          client
        }
      }
    }
    if (best) {
      return { ok: true as const, host, ...best }
    }
  }

  const owner = await host.ownerPlace(bot.id)
  if (!owner) {
    return {
      ok: false as const,
      reason: `Feishu / Lark owner DM pairing is not complete for ${bot.name}.`
    }
  }
  const parsed = parseLarkConversationExternalId(owner.externalId)
  const ownerOpenId = parsed ? parseLarkOwnerOpenIdContainer(parsed.containerId) : null
  if (!parsed || !ownerOpenId) {
    return { ok: false as const, reason: 'Feishu / Lark owner DM address is invalid.' }
  }
  const client = host.getRestClient(parsed.appId)
  if (!client || host.wsManager.getConnectionState(parsed.appId) !== 'connected') {
    return { ok: false as const, reason: 'Feishu / Lark connector is not connected.' }
  }
  const fallbackRegion: LarkRegion = 'feishu'
  return {
    ok: true as const,
    host,
    appId: parsed.appId,
    region: fallbackRegion,
    ownerOpenId,
    lastActivityAt: owner.lastUsedAt,
    client
  }
}

const pendingContinuations = new Map<string, Promise<void>>()

/** Holds inbound replies for a newly opened continuation topic until its workspace link commits (or rolls back). */
export function holdPendingLarkContinuation(
  appId: string,
  ids: readonly (string | undefined)[],
  done: Promise<void>
): void {
  const keys = ids.filter((id): id is string => Boolean(id)).map((id) => `${appId}:${id}`)
  for (const key of keys) {
    pendingContinuations.set(key, done)
  }
  void done.finally(() => {
    for (const key of keys) {
      if (pendingContinuations.get(key) === done) {
        pendingContinuations.delete(key)
      }
    }
  })
}

/** Waits for any in-flight continuation opening this topic to commit its link before inbound routing runs. */
export async function waitPendingLarkContinuation(
  appId: string,
  ids: readonly (string | undefined)[]
): Promise<void> {
  const waits = ids
    .filter((id): id is string => Boolean(id))
    .map((id) => pendingContinuations.get(`${appId}:${id}`))
    .filter((wait): wait is Promise<void> => Boolean(wait))
  if (waits.length > 0) {
    await Promise.all(waits)
  }
}

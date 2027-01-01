import {
  WECOM_DEFAULT_WS_URL,
  isAllowedWeComWsUrl,
  type WeComConnectionState
} from '#shared/connector-bot-wecom-contract'
import type { WeComBotCredential, WeComBotCredentialInput } from './wecom-credential-store'
import type { WeComBridge } from './wecom-bridge'
import type { WeComReplyDrainer } from './wecom-reply-drainer'
import type {
  WeComTransport,
  WeComTransportCallbacks,
  WeComTransportFactory,
  WeComTransportOptions
} from './wecom-transport'

export type ManagedWeComBot = {
  cred: WeComBotCredential
  transport: WeComTransport
  connectionState: WeComConnectionState
  lastError?: string
  lastInboundMessageAt?: number
  authError?: string
  onFirstReady?: () => void
}

export type WeComManagedContext = {
  managed: Map<string, ManagedWeComBot>
  credentialsCache: Map<string, WeComBotCredential>
  pairing: { ensure(botWid: string): string }
  drainer: Pick<WeComReplyDrainer, 'bind' | 'kick' | 'noteBot'>
  bridgeCore: Pick<WeComBridge, 'handleInbound' | 'handleEvent'>
  deps: {
    onStateChanged?: () => void
  }
  now: () => number
  lifecycleGeneration?: number
  isEnabled?(): boolean
  defaultTransportFactory(): Promise<WeComTransportFactory>
  botGeneration?(botWid: string): number
}

/** Saves a credential and starts its managed transport, rolling back if detached meanwhile. */
export async function attachWeComManaged(
  ctx: {
    botGeneration(botWid: string): number
    credentialStore: {
      saveBot(input: WeComBotCredentialInput): Promise<WeComBotCredential>
      deleteBot(botWid: string): Promise<boolean>
    }
    credentialsCache: Map<string, WeComBotCredential>
    ensureManaged(cred: WeComBotCredential, connect?: boolean): Promise<ManagedWeComBot>
  },
  credInput: WeComBotCredentialInput
): Promise<WeComBotCredential> {
  const epoch = ctx.botGeneration(credInput.botWid)
  const saved = await ctx.credentialStore.saveBot(credInput)
  if (ctx.botGeneration(saved.botWid) !== epoch) {
    await ctx.credentialStore.deleteBot(saved.botWid).catch(() => false)
    throw new Error('wecom_detached')
  }
  ctx.credentialsCache.set(saved.botWid, saved)
  try {
    await ctx.ensureManaged(saved, true)
  } catch (error) {
    if (ctx.botGeneration(saved.botWid) !== epoch) {
      await ctx.credentialStore.deleteBot(saved.botWid).catch(() => false)
    }
    throw error
  }
  if (ctx.botGeneration(saved.botWid) !== epoch) {
    throw new Error('wecom_detached')
  }
  return saved
}

export async function ensureWeComManaged(
  ctx: WeComManagedContext,
  cred: WeComBotCredential,
  connect = true
): Promise<ManagedWeComBot> {
  const botGeneration = ctx.botGeneration?.(cred.botWid)
  const isDetached = (): boolean =>
    ctx.botGeneration !== undefined && ctx.botGeneration(cred.botWid) !== botGeneration
  const existing = ctx.managed.get(cred.botWid)
  if (
    existing &&
    existing.cred.secret === cred.secret &&
    (existing.cred.wsUrl ?? '') === (cred.wsUrl ?? '') &&
    existing.cred.botId === cred.botId
  ) {
    existing.cred = cred
    if (
      (ctx.credentialsCache.get(cred.botWid)?.replaceBotWid ?? '') !== (cred.replaceBotWid ?? '')
    ) {
      ctx.credentialsCache.set(cred.botWid, cred)
    }
    ctx.drainer.bind(cred.botWid, cred.installationId)
    if (connect) {
      existing.transport.connect()
    }
    return existing
  }
  if (isDetached()) {
    throw new Error('wecom_detached')
  }
  if (existing) {
    existing.transport.disconnect()
    ctx.managed.delete(cred.botWid)
  }
  const generation = ctx.lifecycleGeneration
  const factory = await ctx.defaultTransportFactory()
  const wsUrl = cred.wsUrl || WECOM_DEFAULT_WS_URL
  // Refuse plaintext non-loopback endpoints before any Secret leaves the process.
  if (!isAllowedWeComWsUrl(wsUrl)) {
    throw new Error('wecom_insecure_ws_url')
  }
  // A stop() or connector switch-off while awaiting the factory invalidates this creation.
  if (
    isDetached() ||
    (generation !== undefined && ctx.lifecycleGeneration !== generation) ||
    (ctx.isEnabled && !ctx.isEnabled())
  ) {
    throw new Error('wecom_stopped')
  }
  // Another concurrent ensureManaged may have installed a matching entry while we awaited.
  const raced = ctx.managed.get(cred.botWid)
  if (
    raced &&
    raced.cred.secret === cred.secret &&
    (raced.cred.wsUrl ?? '') === (cred.wsUrl ?? '') &&
    raced.cred.botId === cred.botId
  ) {
    raced.cred = cred
    ctx.credentialsCache.set(cred.botWid, cred)
    if (connect) {
      raced.transport.connect()
    }
    return raced
  }
  const options: WeComTransportOptions = {
    botId: cred.botWid,
    secret: cred.secret,
    wsUrl
  }
  let entry: ManagedWeComBot | undefined
  const callbacks: WeComTransportCallbacks = {
    onReady: () => {
      if (!entry || ctx.managed.get(cred.botWid) !== entry) {
        return
      }
      entry.connectionState = 'connected'
      entry.lastError = undefined
      entry.authError = undefined
      const cb = entry.onFirstReady
      entry.onFirstReady = undefined
      cb?.()
      ctx.drainer.bind(cred.botWid, cred.installationId)
      ctx.drainer.kick(cred.botWid)
      ctx.deps.onStateChanged?.()
    },
    onMessage: (body, callbackReqId) => {
      if (entry && ctx.managed.get(cred.botWid) === entry) {
        entry.lastInboundMessageAt = ctx.now()
      }
      void ctx.bridgeCore
        .handleInbound(cred.botWid, body, callbackReqId)
        .catch((error) => console.warn('[wecom] inbound handler failed', error))
    },
    onEvent: (body, callbackReqId) => {
      if (entry && ctx.managed.get(cred.botWid) === entry) {
        entry.lastInboundMessageAt = ctx.now()
      }
      void ctx.bridgeCore
        .handleEvent(cred.botWid, body, callbackReqId)
        .catch((error) => console.warn('[wecom] event handler failed', error))
    },
    onKickedByPeer: () => {
      if (!entry || ctx.managed.get(cred.botWid) !== entry) {
        return
      }
      entry.connectionState = 'paused'
      entry.lastError = 'paused_by_peer'
      ctx.deps.onStateChanged?.()
    },
    onStateChange: (state, lastError) => {
      if (!entry || ctx.managed.get(cred.botWid) !== entry) {
        return
      }
      entry.connectionState = state
      if (lastError !== undefined) {
        entry.lastError = lastError
      }
      ctx.deps.onStateChanged?.()
    },
    onAuthError: (errcode, errmsg) => {
      if (!entry || ctx.managed.get(cred.botWid) !== entry) {
        return
      }
      entry.connectionState = 'auth_error'
      entry.authError = errmsg || String(errcode ?? '')
      entry.lastError = entry.authError
      const cb = entry.onFirstReady
      entry.onFirstReady = undefined
      cb?.()
      ctx.deps.onStateChanged?.()
    }
  }
  const transport = factory(options, callbacks)
  entry = {
    cred,
    transport,
    connectionState: transport.state ?? 'connecting'
  }
  ctx.managed.set(cred.botWid, entry)
  ctx.credentialsCache.set(cred.botWid, cred)
  if (!cred.ownerUserId) {
    ctx.pairing.ensure(cred.botWid)
  }
  ctx.drainer.bind(cred.botWid, cred.installationId)
  ctx.drainer.noteBot(cred.botWid)
  if (connect) {
    transport.connect()
  }
  return entry
}

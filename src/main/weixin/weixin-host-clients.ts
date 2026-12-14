// One Weixin account's client and poller wiring, kept out of the host's own state.
import type { WeixinAccountCredential } from './weixin-credential-store'
import type { WeixinPollerManager } from './weixin-poller'
import { WeixinProtocolClient, type WeixinProtocolClientOptions } from './weixin-protocol-client'

export type WeixinAccountActivation = {
  accounts: Map<string, WeixinAccountCredential>
  clients: Map<string, WeixinProtocolClient>
  poller: WeixinPollerManager
  clientOptions: () => WeixinProtocolClientOptions
  /** The test seam's base, when one is set. */
  apiBaseUrl?: string
  isLive: () => boolean
}

/** The stored official base, or the test seam's fake server. */
export function weixinTransportBase(
  apiBaseUrl: string | undefined,
  credential: WeixinAccountCredential
): string {
  return apiBaseUrl ?? credential.baseUrl
}

export function startWeixinPoller(
  deps: WeixinAccountActivation,
  credential: WeixinAccountCredential
): void {
  deps.poller.startAccount({
    ilinkBotId: credential.ilinkBotId,
    botId: credential.botId,
    botToken: credential.botToken,
    baseUrl: weixinTransportBase(deps.apiBaseUrl, credential)
  })
}

export function activateWeixinAccount(
  deps: WeixinAccountActivation,
  credential: WeixinAccountCredential
): void {
  deps.accounts.set(credential.ilinkBotId, credential)
  deps.clients.set(
    credential.ilinkBotId,
    new WeixinProtocolClient({
      ...deps.clientOptions(),
      baseUrl: weixinTransportBase(deps.apiBaseUrl, credential),
      token: credential.botToken
    })
  )
  if (deps.isLive()) {
    startWeixinPoller(deps, credential)
  }
}

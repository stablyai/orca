// One long-poll batch: route each message, then let the bridge open or continue its chat.
import type { WeixinMessage } from './weixin-api-types'
import type { WeixinBridge } from './weixin-bridge'
import type { WeixinAccountCredential } from './weixin-credential-store'
import type { WeixinRouter } from './weixin-router'

export type WeixinBatchDeps = {
  account: WeixinAccountCredential | null
  router: WeixinRouter
  bridge: WeixinBridge
}

export async function handleWeixinMessages(
  deps: WeixinBatchDeps,
  messages: readonly WeixinMessage[]
): Promise<void> {
  const { account, router, bridge } = deps
  if (!account) {
    return
  }
  for (const message of messages) {
    const decision = await router.route(account, message)
    if (decision.kind !== 'message') {
      continue
    }
    try {
      await bridge.dispatchInbound(decision)
    } catch (error) {
      // Released, so the replay after backoff tries this message again once.
      await router.release(account.ilinkBotId, message).catch(() => undefined)
      console.warn(
        '[weixin-host] inbound handling failed:',
        error instanceof Error ? error.message : String(error)
      )
      throw error
    }
  }
}

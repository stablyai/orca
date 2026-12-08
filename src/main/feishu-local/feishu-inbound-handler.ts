import type { Binding } from './feishu-binding'
import type { FeishuInboundMessage, FeishuMessage } from './feishu-message'
import type { FeishuPairing } from './feishu-pairing'
import { feishuDmRefusal } from './feishu-policy'
import { notifyFeishuBusy } from './feishu-replies'
import type { FeishuStore } from './feishu-store-ops'
import type { FeishuTransport } from './feishu-transport'

type Refusal = Omit<Parameters<FeishuStore['recordRefusal']>[1], 'at'>

export async function receiveFeishuInbound(
  api: FeishuTransport,
  m: FeishuInboundMessage,
  context: {
    bot: () => boolean
    binding: Binding
    inbox: FeishuStore
    pairing: () => FeishuPairing | undefined
    wake: () => void
    refuse: (binding: Binding, refusal: Refusal) => Promise<void>
    confirm: (api: FeishuTransport, m: FeishuMessage, challenge: FeishuPairing) => Promise<void>
  }
): Promise<void> {
  try {
    if (!context.bot()) {
      return
    }
    const b = context.binding
    if ('refusal' in m) {
      if (b.owner) {
        await context.refuse(b, m.refusal)
      }
      return
    }
    if (b.owner) {
      if (m.chat_type === 'p2p') {
        const refusal = feishuDmRefusal(b, m)
        if (refusal) {
          await context.refuse(b, refusal)
          return
        }
      }
      const outcome = await context.inbox.admit(b, m, Date.now())
      if (outcome === 'accepted') {
        context.wake()
      } else if (outcome === 'busy') {
        await notifyFeishuBusy(
          api,
          context.inbox,
          b,
          m.message_id,
          m.chat_id,
          m.sender_id,
          m.chat_type === 'p2p' ? undefined : m.group
        )
      }
    } else {
      const pairing = context.pairing()
      if (
        pairing &&
        m.chat_type === 'p2p' &&
        m.message_type === 'text' &&
        pairing.matches(m.content)
      ) {
        await context.confirm(api, m, pairing)
      }
    }
  } finally {
    try {
      await context.inbox.cleanup(Date.now())
    } catch {
      // Best-effort maintenance must not drop a message.
    }
  }
}

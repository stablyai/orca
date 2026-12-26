import type { RuntimeAgentSenderAssociations } from '../../agent-senders/runtime-agent-sender-associations'
import type { MobileSessionTabSubscription } from '../../construction/mobile-session-tab-subscription'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type DeliveryArgs = [
  result: RuntimeMobileSessionTabsResult,
  changeSequence: number,
  clientNavigationId?: string,
  candidates?: readonly MobileSessionTabSubscription[],
  delivery?: 'reconciliation'
]
type SenderPass = ReturnType<RuntimeAgentSenderAssociations['buildForFramePass']>

type DeliveryHost = {
  senders: RuntimeAgentSenderAssociations
  listeners: (
    worktree: string,
    navigation?: string,
    candidates?: readonly MobileSessionTabSubscription[]
  ) => MobileSessionTabSubscription[]
  subscribed: (subscription: MobileSessionTabSubscription) => boolean
  project: (
    frame: RuntimeMobileSessionTabsResult,
    navigation?: string
  ) => RuntimeMobileSessionTabsResult
  deliver: (
    subscription: MobileSessionTabSubscription,
    frame: RuntimeMobileSessionTabsResult,
    sequence: number,
    delivery?: 'reconciliation'
  ) => void
  source: (worktree: string) => unknown
  epoch: () => number | null
  releaseHistory: () => void
}

/** One prepared sender walk serves every frame in a publication pass. */
export function createMobileSessionTabsDelivery(
  host: DeliveryHost
): (...args: DeliveryArgs) => Promise<boolean> {
  const pending: {
    args: DeliveryArgs
    source: unknown
    epoch: number | null
    delivered: boolean
    complete: (delivered: boolean) => void
  }[] = []
  let scheduled = false
  const deliverNow = (args: DeliveryArgs, senderScope: () => SenderPass): void => {
    const [result, sequence, navigation, candidates, delivery] = args
    let frameWithSenders: RuntimeMobileSessionTabsResult | undefined
    for (const subscription of host.listeners(result.worktree, navigation, candidates)) {
      if (!host.subscribed(subscription)) {
        continue
      }
      frameWithSenders ??= {
        ...result,
        agentSenderAssociations: senderScope()(result.worktree)
      }
      const supplied =
        navigation === undefined
          ? host.project(frameWithSenders, subscription.clientNavigationId)
          : frameWithSenders
      host.deliver(subscription, supplied, sequence, delivery)
    }
    const senders = frameWithSenders?.agentSenderAssociations
    if (navigation === undefined && senders) {
      host.senders.acknowledgeFrame(result.worktree, senders)
    }
  }
  const schedule = (): void => {
    if (scheduled) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      const batch = pending.splice(0)
      void host.senders
        .withPreparedPublication(() => {
          let senderScope: SenderPass | undefined
          try {
            for (const item of batch) {
              if (
                host.source(item.args[0].worktree) !== item.source ||
                host.epoch() !== item.epoch
              ) {
                continue
              }
              deliverNow(item.args, () => (senderScope ??= host.senders.buildForFramePass()))
              item.delivered = true
            }
          } finally {
            if (senderScope) {
              host.releaseHistory()
            }
          }
        })
        .catch((error: unknown) => console.warn('[runtime] Sender frame publication failed', error))
        .finally(() => {
          batch.forEach(({ complete, delivered }) => complete(delivered))
          scheduled = false
          if (pending.length) {
            schedule()
          }
        })
    })
  }
  return (...args): Promise<boolean> => {
    const [result, , navigation, candidates] = args
    const listeners = host.listeners(result.worktree, navigation, candidates)
    if (listeners.length === 0) {
      return Promise.resolve(true)
    }
    args[3] = listeners
    const delivered = new Promise<boolean>((complete) => {
      pending.push({
        args,
        source: host.source(result.worktree),
        epoch: host.epoch(),
        delivered: false,
        complete
      })
    })
    schedule()
    return delivered
  }
}

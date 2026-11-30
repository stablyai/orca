import type { RuntimeAgentSenderAssociations } from '../../agent-senders/runtime-agent-sender-associations'
import type { MobileSessionTabSubscription } from '../../construction/runtime-identity-state'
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
const MAX_DELIVERY_BATCH_SIZE = 48
const MAX_COLLECT_SLICE_SIZE = 64

export async function collectMobileSessionTabsFramesInSlices<T>(
  snapshots: Iterable<T>,
  includeAgentSenders: boolean,
  host: {
    senders: Pick<RuntimeAgentSenderAssociations, 'withPreparedPublication' | 'buildForFramePass'>
    toResult: (snapshot: T) => RuntimeMobileSessionTabsResult
    project: (frame: RuntimeMobileSessionTabsResult) => RuntimeMobileSessionTabsResult
    releaseHistory: () => void
  }
): Promise<RuntimeMobileSessionTabsResult[]> {
  const items = [...snapshots]
  const mapSlice = (slice: readonly T[]) => {
    const consume = (): RuntimeMobileSessionTabsResult[] => {
      let senderScope: SenderPass | undefined
      try {
        return slice.map((snapshot) => {
          const result = host.toResult(snapshot)
          const withSenders = includeAgentSenders
            ? {
                ...result,
                agentSenderAssociations: (senderScope ??= host.senders.buildForFramePass())(
                  result.worktree
                )
              }
            : result
          return host.project(withSenders)
        })
      } finally {
        if (senderScope) {
          host.releaseHistory()
        }
      }
    }
    return includeAgentSenders ? host.senders.withPreparedPublication(consume) : consume()
  }
  if (items.length <= MAX_COLLECT_SLICE_SIZE) {
    return mapSlice(items)
  }
  const results: RuntimeMobileSessionTabsResult[] = []
  for (let start = 0; start < items.length; start += MAX_COLLECT_SLICE_SIZE) {
    if (start > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const mapped = await mapSlice(items.slice(start, start + MAX_COLLECT_SLICE_SIZE))
    for (const item of mapped) {
      results.push(item)
    }
  }
  return results
}

export function createMobileSessionTabsDelivery(
  host: DeliveryHost
): (...args: DeliveryArgs) => Promise<void> {
  const pending: {
    args: DeliveryArgs
    source: unknown
    epoch: number | null
    complete: () => void
  }[] = []
  let scheduled = false
  const deliverNow = (args: DeliveryArgs, senderScope: () => SenderPass): void => {
    const [result, sequence, navigation, candidates, delivery] = args
    const { agentSenderAssociations: _senders, ...tabsOnly } = result
    let desktopFrame: RuntimeMobileSessionTabsResult | undefined
    for (const subscription of host.listeners(result.worktree, navigation, candidates)) {
      if (!host.subscribed(subscription)) {
        continue
      }
      let frame = tabsOnly
      if (subscription.clientKind !== 'mobile') {
        desktopFrame ??= {
          ...result,
          agentSenderAssociations: senderScope()(result.worktree)
        }
        frame = desktopFrame
      }
      const supplied =
        navigation === undefined ? host.project(frame, subscription.clientNavigationId) : frame
      host.deliver(subscription, supplied, sequence, delivery)
    }
    const senders = desktopFrame?.agentSenderAssociations
    if (navigation === undefined && senders) {
      host.senders.acknowledgeFrame(result.worktree, senders)
    }
  }
  const flushNext = (): void => {
    const batch = pending.splice(0, MAX_DELIVERY_BATCH_SIZE)
    void host.senders
      .withPreparedPublication(() => {
        let senderScope: SenderPass | undefined
        try {
          for (const { args, source, epoch } of batch) {
            if (host.source(args[0].worktree) !== source || host.epoch() !== epoch) {
              continue
            }
            deliverNow(args, () => (senderScope ??= host.senders.buildForFramePass()))
          }
        } finally {
          if (senderScope) {
            host.releaseHistory()
          }
        }
      })
      .catch((error: unknown) => console.warn('[runtime] Sender frame publication failed', error))
      .finally(() => {
        batch.forEach(({ complete }) => complete())
        scheduled = false
        if (pending.length) {
          schedule(true)
        }
      })
  }
  const schedule = (yieldEventLoop = false): void => {
    if (scheduled) {
      return
    }
    scheduled = true
    if (yieldEventLoop) {
      setImmediate(flushNext)
    } else {
      queueMicrotask(flushNext)
    }
  }
  return (...args): Promise<void> => {
    const [result, , navigation, candidates] = args
    const listeners = host.listeners(result.worktree, navigation, candidates)
    args[3] = listeners
    if (!listeners.some((subscription) => subscription.clientKind !== 'mobile')) {
      deliverNow(args, () => {
        throw new Error('Mobile frames do not contain sender associations')
      })
      return Promise.resolve()
    }
    const delivered = new Promise<void>((complete) => {
      pending.push({ args, source: host.source(result.worktree), epoch: host.epoch(), complete })
    })
    schedule()
    return delivered
  }
}

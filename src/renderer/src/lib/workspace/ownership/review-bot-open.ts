import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { BotOpenTarget } from '../../../../../shared/window-ownership/bot-open-request'
import { routeBotOpen, type RoutableBotHome } from './route-bot-open'

const channelName = (id: string) => `orca.bot-review.${id}`

// A buffered request must hear back from its live sender before it can navigate.
export async function deliver(
  owner: RoutableBotHome,
  target: BotOpenTarget,
  signal: AbortSignal,
  local: () => Promise<boolean>
): Promise<boolean> {
  signal.throwIfAborted()
  const id = createNonSecureContextUuid()
  const delivery = Promise.withResolvers<boolean>()
  if (!routeBotOpen(owner, target, delivery.resolve, id)) {
    return local()
  }
  return waitForReviewOpen(id, signal, delivery.promise)
}

export async function waitForReviewOpen(
  id: string,
  signal: AbortSignal,
  delivery: Promise<boolean>
): Promise<boolean> {
  const result = Promise.withResolvers<boolean>()
  void delivery.then((ok) => {
    if (!ok) {
      result.resolve(false)
    }
  })
  const channel = new BroadcastChannel(channelName(id))
  const cancel = () => result.resolve(false)
  const timeout = setTimeout(cancel, 30_000)
  signal.addEventListener('abort', cancel)
  channel.onmessage = ({ data }) => {
    if (data === 'ready' && !signal.aborted) {
      channel.postMessage('open')
    }
    if (typeof data === 'boolean') {
      result.resolve(data)
    }
  }
  try {
    return (await result.promise) && !signal.aborted
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    channel.postMessage('cancel')
    channel.close()
  }
}

export async function receiveReviewOpen(
  id: string,
  open: (signal: AbortSignal) => Promise<boolean>
): Promise<boolean> {
  const channel = new BroadcastChannel(channelName(id))
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel, 30_000)
  const ready = Promise.withResolvers<boolean>()
  const cancelled = Promise.withResolvers<false>()
  signal.addEventListener(
    'abort',
    () => {
      ready.resolve(false)
      cancelled.resolve(false)
    },
    { once: true }
  )
  window.addEventListener('keydown', cancel, { capture: true, signal })
  window.addEventListener('pointerdown', cancel, { capture: true, signal })
  channel.onmessage = ({ data }) => {
    if (data === 'open') {
      ready.resolve(true)
    }
    if (data === 'cancel') {
      cancel()
    }
  }
  try {
    channel.postMessage('ready')
    const opened =
      (await ready.promise) &&
      !signal.aborted &&
      (await Promise.race([open(signal), cancelled.promise]))
    const success = opened && !signal.aborted
    channel.postMessage(success)
    return success
  } catch {
    channel.postMessage(false)
    return false
  } finally {
    clearTimeout(timeout)
    cancel()
    channel.close()
  }
}

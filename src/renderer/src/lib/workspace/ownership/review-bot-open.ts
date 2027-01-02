import type { BotOpenTarget } from '#shared/window-ownership/bot-open-request'
import { botOpenChannel, routeBotOpenWithResult, type RoutableBotHome } from './route-bot-open'

// A buffered request must hear back from its live sender before it can navigate.
export async function deliver(
  owner: RoutableBotHome,
  target: BotOpenTarget,
  signal: AbortSignal,
  local: () => Promise<boolean>
): Promise<boolean> {
  signal.throwIfAborted()
  return routeBotOpenWithResult(owner, target, signal) ?? local()
}

export async function receiveReviewOpen(
  id: string,
  open: (signal: AbortSignal) => Promise<boolean>
): Promise<void> {
  const channel = new BroadcastChannel(botOpenChannel(id))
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
    channel.postMessage(opened && !signal.aborted)
  } catch {
    channel.postMessage(false)
  } finally {
    clearTimeout(timeout)
    cancel()
    channel.close()
  }
}

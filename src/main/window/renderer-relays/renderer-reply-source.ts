import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'

export type RendererReplyEvent = {
  readonly sender: { readonly id: number }
  readonly senderFrame?: unknown
}
export type RendererReplyListener = (event: RendererReplyEvent, ...args: any[]) => void
export type RendererReplySource = {
  on(channel: string, listener: RendererReplyListener): unknown
  removeListener(channel: string, listener: RendererReplyListener): unknown
}
export type RendererRelayWindow = Partial<FanoutEventSource> & {
  readonly webContents: FanoutEventSource & {
    readonly id: number
    readonly mainFrame?: unknown
    isDestroyed(): boolean
    send(channel: string, ...args: unknown[]): void
  }
  isDestroyed(): boolean
}

export function isFanoutEventSource(value: Partial<FanoutEventSource>): value is FanoutEventSource {
  return typeof value.on === 'function' && typeof value.removeListener === 'function'
}

export function isSameRendererSender(
  sender: { readonly id: number },
  target: { readonly id: number }
): boolean {
  return sender === target || (typeof sender.id === 'number' && sender.id === target.id)
}

type ChannelFanout = { listener: RendererReplyListener; callbacks: Set<RendererReplyListener> }
const fanoutsBySource = new WeakMap<RendererReplySource, Map<string, ChannelFanout>>()

/** Subscribe through one shared listener per (replySource, channel) so overlapping relays stay bounded. */
export function addRendererReplyListener(
  source: RendererReplySource,
  channel: string,
  callback: RendererReplyListener
): () => void {
  let fanouts = fanoutsBySource.get(source)
  if (!fanouts) {
    fanouts = new Map()
    fanoutsBySource.set(source, fanouts)
  }
  let fanout = fanouts.get(channel)
  if (!fanout) {
    const callbacks = new Set<RendererReplyListener>()
    const listener: RendererReplyListener = (event, ...args) => {
      for (const cb of Array.from(callbacks)) {
        if (callbacks.has(cb)) {
          cb(event, ...args)
        }
      }
    }
    fanout = { listener, callbacks }
    fanouts.set(channel, fanout)
    source.on(channel, listener)
  }
  const active = fanout
  const ownCallback: RendererReplyListener = (event, ...args) => callback(event, ...args)
  active.callbacks.add(ownCallback)
  return () => {
    if (!active.callbacks.delete(ownCallback) || active.callbacks.size > 0) {
      return
    }
    source.removeListener(channel, active.listener)
    const current = fanoutsBySource.get(source)
    if (current?.get(channel) === active) {
      current.delete(channel)
      if (current.size === 0) {
        fanoutsBySource.delete(source)
      }
    }
  }
}

import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'

export type RendererReplyEvent = {
  readonly sender: { readonly id: number }
  readonly senderFrame?: unknown
}
export type RendererReplySource = FanoutEventSource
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

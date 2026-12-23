import type {
  BrowserClientPageRendererReply as RendererReply,
  BrowserClientPageRendererRequest as RendererRequest
} from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import type { BrowserClientPageRenderer } from './browser-client-page-renderer-contract'
import type {
  BrowserClientPageRendererEndpoint,
  BrowserClientPageRendererFrame,
  BrowserClientPageRendererReplyEvent
} from './browser-client-page-renderer-reply-admission'

export type ReplyListener = (event: BrowserClientPageRendererReplyEvent, reply: unknown) => void

export type BrowserClientPageRendererTransport = {
  onReply(listener: ReplyListener): void
  offReply(listener: ReplyListener): void
}

export type RendererState = {
  readonly rendererId: number
  endpoint: BrowserClientPageRendererEndpoint
  frame: BrowserClientPageRendererFrame
  bridge: BrowserClientPageRenderer | null
}

export type PendingRequest = {
  state: RendererState
  request: RendererRequest
  signal: AbortSignal | null
  onAbort: (() => void) | null
  timer: ReturnType<typeof setTimeout>
  resolve: (reply: RendererReply) => void
  reject: (error: Error) => void
}

export type RendererRequestInput = RendererRequest extends infer Request
  ? Request extends { requestId: string }
    ? Omit<Request, 'requestId'>
    : never
  : never

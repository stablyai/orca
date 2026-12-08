import type { FeishuGroupRoute, FeishuInboundMessage } from './feishu-message'

export type FeishuReply = { type: 'text' | 'post' | 'file'; content: unknown }
export type FeishuReplyThread = Pick<FeishuGroupRoute, 'inThread' | 'rootId'>
export type FeishuTransport = {
  listen(
    ready: () => void,
    reconnecting: () => void,
    receive: (message: FeishuInboundMessage) => Promise<void>
  ): Promise<void>
  original(mid: string): Promise<unknown>
  download(mid: string, key: string, kind: 'image' | 'file', limit: number): Promise<Buffer>
  upload(name: string, bytes: Uint8Array): Promise<string>
  addReaction?(mid: string, emoji: string): Promise<string>
  removeReaction?(mid: string, reactionId?: string, signal?: AbortSignal): Promise<void>
  reply(
    mid: string,
    chat: string,
    message: FeishuReply,
    uuid: string,
    thread?: FeishuReplyThread
  ): Promise<void>
}

/** A recalled original or a missing topic cannot accept another reply. */
export class FeishuReplyTargetGone extends Error {}
export class FeishuPermissionError extends Error {}
export class FeishuUploadPermissionError extends Error {}
export class FeishuReactionRequestError extends Error {
  constructor(
    message: string,
    readonly definitive: boolean
  ) {
    super(message)
  }
}

// The send half of the WeChat host service: one entry per message type, each resolving the
// connected client, the owner's peer id and the stored context token before handing off.
import type {
  WechatApiClient,
  WechatSendFileOptions,
  WechatSendImageOptions,
  WechatSendResult,
  WechatSendVoiceOptions
} from './wechat-api-client'

export type WechatHostSenderDeps = {
  getClient: (wechatBotId: string) => WechatApiClient | null
  /** The owner the bot answers; the peer every send names. */
  peerUserIdOf: (wechatBotId: string) => string
  /** The last context token iLink issued for that peer, echoed back on the reply. */
  contextTokenOf: (wechatBotId: string, peerUserId: string) => string | undefined
}

export class WechatHostSender {
  private readonly deps: WechatHostSenderDeps

  constructor(deps: WechatHostSenderDeps) {
    this.deps = deps
  }

  async sendText(
    wechatBotId: string,
    toUserId: string,
    text: string,
    contextToken?: string
  ): Promise<WechatSendResult> {
    const client = this.deps.getClient(wechatBotId)
    if (!client) {
      throw new Error(`wechat bot not connected: ${wechatBotId}`)
    }
    const token = contextToken ?? this.deps.contextTokenOf(wechatBotId, toUserId)
    return client.sendTextMessage({ toUserId, text, contextToken: token })
  }

  async sendImage(
    wechatBotId: string,
    options: Omit<WechatSendImageOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.withClient(wechatBotId, options.contextToken, (client, contextToken) =>
      client.sendImageMessage({
        ...options,
        toUserId: this.deps.peerUserIdOf(wechatBotId),
        contextToken
      })
    )
  }

  async sendVoice(
    wechatBotId: string,
    options: Omit<WechatSendVoiceOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.withClient(wechatBotId, options.contextToken, (client, contextToken) =>
      client.sendVoiceMessage({
        ...options,
        toUserId: this.deps.peerUserIdOf(wechatBotId),
        contextToken
      })
    )
  }

  async sendFile(
    wechatBotId: string,
    options: Omit<WechatSendFileOptions, 'toUserId'>
  ): Promise<WechatSendResult> {
    return this.withClient(wechatBotId, options.contextToken, (client, contextToken) =>
      client.sendFileMessage({
        ...options,
        toUserId: this.deps.peerUserIdOf(wechatBotId),
        contextToken
      })
    )
  }

  private async withClient(
    wechatBotId: string,
    callerToken: string | undefined,
    send: (client: WechatApiClient, contextToken: string | undefined) => Promise<WechatSendResult>
  ): Promise<WechatSendResult> {
    const client = this.deps.getClient(wechatBotId)
    if (!client) {
      throw new Error(`wechat bot not connected: ${wechatBotId}`)
    }
    const peerUserId = this.deps.peerUserIdOf(wechatBotId)
    // A caller-supplied token wins, as the text path does; the stored token is the fallback.
    return send(client, callerToken ?? this.deps.contextTokenOf(wechatBotId, peerUserId))
  }
}

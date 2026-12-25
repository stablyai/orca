import { randomUUID } from 'node:crypto'
import type { DingTalkCredentials } from '../../shared/connector-bot-dingtalk-contract'
import { DingTalkDirectory } from './dingtalk-directory'
import { type DingTalkHttp, DingTalkRequestError, dingTalkString } from './dingtalk-http'
import type { DingTalkTarget } from './dingtalk-message'

const AI_TEMPLATE = '02fcf2f4-5e02-4a85-b672-46d1f715543e.schema'

function space(target: DingTalkTarget, robotCode: string) {
  if (target.kind === 'group') {
    return {
      openSpaceId: `dtv1.card//IM_GROUP.${target.id}`,
      imGroupOpenDeliverModel: { robotCode }
    }
  }
  return {
    openSpaceId: `dtv1.card//IM_ROBOT.${target.id}`,
    imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode }
  }
}

function cardContent(flowStatus: '1' | '2' | '3' | '5', markdown: string) {
  return {
    cardParamMap: {
      flowStatus,
      msgContent: markdown,
      staticMsgContent: '',
      sys_full_json_obj: JSON.stringify({ order: ['msgContent'] }),
      config: JSON.stringify({ autoLayout: true })
    }
  }
}

export class DingTalkOpenApi {
  deliveryRejected = false
  readonly directory: DingTalkDirectory
  private token?: { value: string; expiry: number }
  private pendingToken?: Promise<string>

  constructor(
    private readonly http: DingTalkHttp,
    private readonly credential: DingTalkCredentials,
    private readonly signal?: AbortSignal,
    private readonly changed?: () => void
  ) {
    this.directory = new DingTalkDirectory(http, credential, () => this.accessToken(), signal)
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiry > Date.now()) {
      return this.token.value
    }
    this.pendingToken ??= this.http
      .request(
        '/v1.0/oauth2/accessToken',
        {
          appKey: this.credential.clientId,
          appSecret: this.credential.clientSecret
        },
        { signal: this.signal }
      )
      .then((body) => {
        const value = dingTalkString(body.accessToken)
        if (!value) {
          throw new DingTalkRequestError('rejected')
        }
        const expiresIn = typeof body.expireIn === 'number' ? body.expireIn : 60
        this.token = { value, expiry: Date.now() + Math.max(0, expiresIn - 60) * 1_000 }
        return value
      })
      .finally(() => {
        this.pendingToken = undefined
      })
    return this.pendingToken
  }

  private async call(path: string, body: object, method: 'POST' | 'PUT' = 'POST'): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken()
      try {
        await this.http.request(path, body, { method, token, signal: this.signal })
        return
      } catch (error) {
        if (
          !(error instanceof DingTalkRequestError) ||
          error.kind !== 'auth_error' ||
          attempt > 0
        ) {
          throw error
        }
        if (this.token?.value === token) {
          this.token = undefined
        }
      }
    }
  }

  private markDelivery(rejected: boolean) {
    if (this.deliveryRejected !== rejected) {
      this.deliveryRejected = rejected
      this.changed?.()
    }
  }

  sendMarkdown(target: DingTalkTarget, markdown: string): Promise<void> {
    const group = target.kind === 'group'
    return this.call(
      group ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend',
      {
        robotCode: this.credential.clientId,
        ...(group ? { openConversationId: target.id } : { userIds: [target.id] }),
        msgKey: 'sampleMarkdown',
        msgParam: JSON.stringify({ title: 'Orca', text: markdown })
      }
    ).then(
      () => this.markDelivery(false),
      (error: unknown) => {
        if (error instanceof DingTalkRequestError && error.kind === 'rejected') {
          this.markDelivery(true)
        }
        throw error
      }
    )
  }

  createCard(target: DingTalkTarget, outTrackId: string): Promise<void> {
    return this.call('/v1.0/card/instances/createAndDeliver', {
      outTrackId,
      cardTemplateId: AI_TEMPLATE,
      cardData: cardContent('1', ''),
      imGroupOpenSpaceModel: { supportForward: false },
      imRobotOpenSpaceModel: { supportForward: false },
      userIdType: 1,
      ...space(target, this.credential.clientId)
    })
  }

  async updateCard(
    outTrackId: string,
    markdown: string,
    phase: 'stream' | 'done' | 'failed'
  ): Promise<void> {
    await this.call(
      '/v1.0/card/instances',
      {
        outTrackId,
        cardData: cardContent(phase === 'done' ? '3' : phase === 'failed' ? '5' : '2', markdown),
        cardUpdateOptions: { updateCardDataByKey: true }
      },
      'PUT'
    )
    if (phase === 'done') {
      this.markDelivery(false)
    }
  }

  streamCard(outTrackId: string, markdown: string, final: boolean): Promise<void> {
    return this.call(
      '/v1.0/card/streaming',
      {
        outTrackId,
        guid: randomUUID(),
        key: 'msgContent',
        content: markdown,
        isFull: true,
        isFinalize: final,
        isError: false
      },
      'PUT'
    )
  }

  react(
    conversationId: string,
    msgId: string,
    label: '🤔Thinking' | '🥳Done',
    recall = false
  ): Promise<void> {
    const done = label === '🥳Done'
    return this.call(recall ? '/v1.0/robot/emotion/recall' : '/v1.0/robot/emotion/reply', {
      robotCode: this.credential.clientId,
      openMsgId: msgId,
      openConversationId: conversationId,
      emotionType: 2,
      emotionName: label,
      textEmotion: {
        emotionId: done ? '54054' : '2659900',
        emotionName: label,
        text: label,
        backgroundId: done ? 'im_bg_5' : 'im_bg_1'
      }
    })
  }
}

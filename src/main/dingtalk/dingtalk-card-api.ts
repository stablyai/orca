// DingTalk AI card (create, deliver, status, streaming) and text emotion calls.
import { DINGTALK_DEFAULT_CARD_TEMPLATE_ID } from '../../shared/connector-bot-dingtalk-contract'
import type { DingTalkRestClient, DingTalkTarget } from './dingtalk-rest-client'

export const DINGTALK_EMOTION_THINKING = '🤔Thinking'
export const DINGTALK_EMOTION_DONE = '🥳Done'

/** Best effort text emotion on a user's message (bot messages are refused by DingTalk). */
export function sendDingTalkEmotion(
  client: DingTalkRestClient,
  openConversationId: string,
  openMsgId: string,
  name: string,
  recall = false
): Promise<unknown> {
  return client.call('POST', recall ? '/v1.0/robot/emotion/recall' : '/v1.0/robot/emotion/reply', {
    robotCode: client.clientId,
    openConversationId,
    openMsgId,
    emotionType: 2,
    emotionName: name,
    textEmotion: { emotionId: '2659900', emotionName: name, text: name, backgroundId: 'im_bg_1' }
  })
}

export async function createAndDeliverDingTalkCard(
  client: DingTalkRestClient,
  params: { outTrackId: string; target: DingTalkTarget; templateId?: string }
): Promise<void> {
  await client.call('POST', '/v1.0/card/instances', {
    cardTemplateId: params.templateId ?? DINGTALK_DEFAULT_CARD_TEMPLATE_ID,
    outTrackId: params.outTrackId,
    cardData: { cardParamMap: { config: JSON.stringify({ autoLayout: true }) } },
    callbackType: 'STREAM',
    imGroupOpenSpaceModel: { supportForward: true },
    imRobotOpenSpaceModel: { supportForward: true }
  })
  const { target } = params
  await client.call(
    'POST',
    '/v1.0/card/instances/deliver',
    target.kind === 'group'
      ? {
          outTrackId: params.outTrackId,
          userIdType: 1,
          openSpaceId: `dtv1.card//IM_GROUP.${target.openConversationId}`,
          imGroupOpenDeliverModel: { robotCode: client.clientId }
        }
      : {
          outTrackId: params.outTrackId,
          userIdType: 1,
          openSpaceId: `dtv1.card//IM_ROBOT.${target.staffId}`,
          // Must be the Deliver model: the Space variant is refused with spaceDeliverModelEmpty.
          imRobotOpenDeliverModel: {
            spaceType: 'IM_ROBOT',
            robotCode: client.clientId,
            extension: { dynamicSummary: 'true' }
          }
        }
  )
}

/** flowStatus 2 = INPUTING, 3 = FINISHED, 5 = FAILED. */
export function setDingTalkCardStatus(
  client: DingTalkRestClient,
  outTrackId: string,
  flowStatus: '2' | '3' | '5',
  content: string
): Promise<unknown> {
  return client.call('PUT', '/v1.0/card/instances', {
    outTrackId,
    cardData: {
      cardParamMap: {
        flowStatus,
        msgContent: content,
        staticMsgContent: '',
        sys_full_json_obj: JSON.stringify({ order: ['msgContent'] }),
        config: JSON.stringify({ autoLayout: true })
      }
    },
    ...(flowStatus === '2' ? {} : { cardUpdateOptions: { updateCardDataByKey: true } })
  })
}

export function streamDingTalkCard(
  client: DingTalkRestClient,
  outTrackId: string,
  content: string,
  isFinalize: boolean
): Promise<unknown> {
  return client.call('PUT', '/v1.0/card/streaming', {
    outTrackId,
    guid: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    key: 'msgContent',
    content,
    isFull: true,
    isFinalize,
    isError: false
  })
}

import type { Client } from '@larksuiteoapi/node-sdk'
import { z } from 'zod'
import { FEISHU_ACK_REACTION } from './feishu-reactions'
import { FeishuReactionRequestError } from './feishu-transport'

export const FEISHU_REACTION_ID = /^[A-Za-z0-9_-]{1,256}$/
export const FEISHU_REACTION_PAGE_TOKEN = /^[A-Za-z0-9_+/=-]{1,2048}$/

export async function addFeishuReaction(
  client: Client,
  mid: string,
  emoji: string,
  signal: AbortSignal
): Promise<string> {
  signal.throwIfAborted()
  const result = await client.im.v1.messageReaction
    .create({
      path: { message_id: mid },
      data: { reaction_type: { emoji_type: emoji } }
    })
    .catch((error: unknown) => {
      throw reactionFailure('Feishu reaction failed', errorCode(error), responseStatus(error))
    })
  const reactionId = result.data?.reaction_id
  if (result.code !== 0) {
    throw reactionFailure('Feishu reaction failed', result.code)
  }
  if (!reactionId || !FEISHU_REACTION_ID.test(reactionId)) {
    throw new FeishuReactionRequestError('Feishu returned an invalid reaction id', false)
  }
  return reactionId
}

export async function removeFeishuReaction(
  client: Client,
  mid: string,
  appId: string,
  reactionId: string | undefined,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const storedId = reactionId && FEISHU_REACTION_ID.test(reactionId) ? reactionId : undefined
  const id = storedId ?? (await findOwnReaction(client, mid, appId, FEISHU_ACK_REACTION, signal))
  if (!id) {
    return
  }
  try {
    const result = await client.im.v1.messageReaction.delete({
      path: { message_id: mid, reaction_id: id }
    })
    if (result.code !== 0 && !reactionAlreadyGone(result.code)) {
      throw new Error('Feishu reaction removal failed')
    }
  } catch (error) {
    const code = errorCode(error)
    if (!reactionAlreadyGone(code)) {
      throw reactionFailure('Feishu reaction removal failed', code, responseStatus(error))
    }
  }
}

function reactionAlreadyGone(code: unknown): boolean {
  return code === 230110 || code === 231003 || code === 231010 || code === 231011
}

function errorCode(error: unknown): number | undefined {
  return z.object({ response: z.object({ data: z.object({ code: z.number() }) }) }).safeParse(error)
    .data?.response.data.code
}

function responseStatus(error: unknown): number | undefined {
  return z.object({ response: z.object({ status: z.number() }) }).safeParse(error).data?.response
    .status
}

function reactionFailure(
  message: string,
  code?: number,
  status?: number
): FeishuReactionRequestError {
  const definite =
    code !== undefined &&
    code !== 231015 &&
    status !== 429 &&
    (status === undefined || status < 500)
  return new FeishuReactionRequestError(message, definite)
}

async function findOwnReaction(
  client: Client,
  mid: string,
  appId: string,
  emoji: string,
  signal: AbortSignal
): Promise<string | null> {
  let pageToken: string | undefined
  for (let page = 0; page < 20; page++) {
    signal.throwIfAborted()
    const result = await client.im.v1.messageReaction.list({
      path: { message_id: mid },
      params: {
        reaction_type: emoji,
        page_size: 50,
        ...(pageToken ? { page_token: pageToken } : {})
      }
    })
    if (result.code !== 0) {
      if (reactionAlreadyGone(result.code)) {
        return null
      }
      throw new Error('Could not list Feishu reactions')
    }
    const mine = result.data?.items.find(
      (item) => item.operator?.operator_type === 'app' && item.operator.operator_id === appId
    )
    if (mine?.reaction_id) {
      if (!FEISHU_REACTION_ID.test(mine.reaction_id)) {
        throw new FeishuReactionRequestError('Feishu returned an invalid reaction id', false)
      }
      return mine.reaction_id
    }
    if (!result.data?.has_more || !result.data.page_token) {
      return null
    }
    if (!FEISHU_REACTION_PAGE_TOKEN.test(result.data.page_token)) {
      throw new FeishuReactionRequestError('Feishu returned an invalid reaction page token', false)
    }
    pageToken = result.data.page_token
  }
  return null
}

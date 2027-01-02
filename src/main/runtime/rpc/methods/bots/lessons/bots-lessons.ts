import type * as z from 'zod'
import {
  BotLessonsApprove,
  BotLessonsDecline,
  BotLessonsGet,
  BotLessonsList,
  BotLessonsPropose,
  BotLessonsUpdate,
  BotLessonsWithdraw
} from '#shared/rpc-contract/bots-lessons-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { BotSharedLessonError } from '../../../../../bots/lessons/bot-shared-lesson-error'
import { defineMethod, notShared } from '../../../core'
import {
  requireOwnerLessonsCaller,
  resolveLessonsCaller,
  type BotLessonsRpcContext
} from './lessons-caller'

const LOCAL_OWNER_ONLY = {
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' }
} as const

export async function handleBotsLessonsPropose(
  params: z.output<typeof BotLessonsPropose>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.propose']> {
  const caller = await resolveLessonsCaller(context, params, {
    allowBot: true,
    allowLookAround: false
  })
  const bots = context.runtime.parts.bots.records.list()
  let sourceBotId: string
  let sourceBotName: string | undefined
  if (caller.kind === 'bot') {
    if (params.sourceBotId !== undefined && params.sourceBotId !== caller.bot.id) {
      throw new BotSharedLessonError(
        'forbidden',
        'A bot can only propose shared lessons under its own identity.'
      )
    }
    sourceBotId = caller.bot.id
    sourceBotName = caller.bot.name
  } else {
    if (!params.sourceBotId) {
      throw new BotSharedLessonError(
        'invalid_argument',
        'Specify sourceBotId when proposing a shared lesson as the owner.'
      )
    }
    const sourceBot = bots.find((entry) => entry.id === params.sourceBotId)
    if (!sourceBot) {
      throw new BotSharedLessonError(
        'invalid_argument',
        `Unknown source bot: ${params.sourceBotId}`
      )
    }
    sourceBotId = sourceBot.id
    sourceBotName = sourceBot.name
  }
  const lesson = await context.runtime.parts.bots.botLessons.propose({
    title: params.title,
    body: params.body,
    whenToUse: params.whenToUse,
    sourceBotId,
    sourceBotName,
    targetBotIds: params.targetBotIds,
    sourceTask: params.sourceTask,
    sourceItemId: params.sourceItemId
  })
  return { lesson }
}

export async function handleBotsLessonsList(
  params: z.output<typeof BotLessonsList>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.list']> {
  const caller = await resolveLessonsCaller(context, params, {
    allowBot: true,
    allowLookAround: true
  })
  const service = context.runtime.parts.bots.botLessons
  if (caller.kind === 'bot') {
    if (
      (params.status !== undefined && params.status !== 'approved') ||
      (params.targetBotId !== undefined && params.targetBotId !== caller.bot.id)
    ) {
      return { lessons: [] }
    }
    const lessons = await service.list({
      status: 'approved',
      targetBotId: caller.bot.id,
      ...(params.sourceBotId ? { sourceBotId: params.sourceBotId } : {})
    })
    return { lessons }
  }
  const lessons = await service.list({
    ...(params.status ? { status: params.status } : {}),
    ...(params.targetBotId ? { targetBotId: params.targetBotId } : {}),
    ...(params.sourceBotId ? { sourceBotId: params.sourceBotId } : {})
  })
  return { lessons }
}

export async function handleBotsLessonsGet(
  params: z.output<typeof BotLessonsGet>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.get']> {
  const caller = await resolveLessonsCaller(context, params, {
    allowBot: true,
    allowLookAround: true
  })
  const service = context.runtime.parts.bots.botLessons
  const lesson =
    caller.kind === 'bot'
      ? await service.getApprovedForBot(params.lessonId, caller.bot.id)
      : await service.get(params.lessonId)
  if (!lesson) {
    throw new BotSharedLessonError('not_found', 'Shared lesson not found.')
  }
  return { lesson }
}

export async function handleBotsLessonsApprove(
  params: z.output<typeof BotLessonsApprove>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.approve']> {
  await requireOwnerLessonsCaller(context, params)
  const lesson = await context.runtime.parts.bots.botLessons.approve({
    lessonId: params.lessonId,
    targetBotIds: params.targetBotIds,
    title: params.title,
    body: params.body,
    whenToUse: params.whenToUse
  })
  return { lesson }
}

export async function handleBotsLessonsDecline(
  params: z.output<typeof BotLessonsDecline>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.decline']> {
  await requireOwnerLessonsCaller(context, params)
  const lesson = await context.runtime.parts.bots.botLessons.decline(params.lessonId)
  return { lesson }
}

export async function handleBotsLessonsUpdate(
  params: z.output<typeof BotLessonsUpdate>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.update']> {
  await requireOwnerLessonsCaller(context, params)
  const lesson = await context.runtime.parts.bots.botLessons.update({
    lessonId: params.lessonId,
    title: params.title,
    body: params.body,
    whenToUse: params.whenToUse,
    targetBotIds: params.targetBotIds
  })
  return { lesson }
}

export async function handleBotsLessonsWithdraw(
  params: z.output<typeof BotLessonsWithdraw>,
  context: BotLessonsRpcContext
): Promise<RpcResultByMethod['bots.lessons.withdraw']> {
  await requireOwnerLessonsCaller(context, params)
  const lesson = await context.runtime.parts.bots.botLessons.withdraw(params.lessonId)
  return { lesson }
}

export const BOT_LESSONS_METHODS = [
  defineMethod({
    name: 'bots.lessons.propose',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsPropose,
    handler: (params, context) => handleBotsLessonsPropose(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.list',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsList,
    handler: (params, context) => handleBotsLessonsList(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.get',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsGet,
    handler: (params, context) => handleBotsLessonsGet(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.approve',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsApprove,
    handler: (params, context) => handleBotsLessonsApprove(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.decline',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsDecline,
    handler: (params, context) => handleBotsLessonsDecline(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.update',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsUpdate,
    handler: (params, context) => handleBotsLessonsUpdate(params, context)
  }),
  defineMethod({
    name: 'bots.lessons.withdraw',
    ...LOCAL_OWNER_ONLY,
    params: BotLessonsWithdraw,
    handler: (params, context) => handleBotsLessonsWithdraw(params, context)
  })
] as const

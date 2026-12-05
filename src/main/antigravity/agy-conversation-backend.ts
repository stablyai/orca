import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpConversationBackend } from '../acp/launch/acp-launch-contract'
import { savedChatAuthOverridesAgyHost } from './antigravity-chat-route'

const MAX_CURSOR_LENGTH = 4096
const cursorSchema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    auth: z.enum(['agy-login', 'gemini-api-key', 'agent-platform']),
    model: z.string().min(1).max(256).optional()
  })
)

export function readAgyConversationBackend(cursor: string | undefined) {
  if (!cursor || cursor.length > MAX_CURSOR_LENGTH) {
    return undefined
  }
  try {
    return cursorSchema.safeParse(JSON.parse(cursor)).data
  } catch {
    return undefined
  }
}

function authRoute({ antigravityChatAuth }: Parameters<AcpConversationBackend['record']>[0]) {
  return savedChatAuthOverridesAgyHost(antigravityChatAuth)
    ? antigravityChatAuth.method
    : 'agy-login'
}

function modelSelectOption(response: Parameters<AcpConversationBackend['record']>[1]) {
  const option = response.configOptions?.find(({ category }) => category === 'model')
  return option?.type === 'select' ? option : undefined
}

function modelSelectOptionIds(option: ReturnType<typeof modelSelectOption>): string[] {
  if (!option) {
    return []
  }
  return option.options.flatMap((entry) =>
    'options' in entry ? entry.options.map(({ value }) => value) : [entry.value]
  )
}

function resumeModelInventory(response: Parameters<AcpConversationBackend['record']>[1]) {
  const { models } = response
  if (models && models.availableModels.length > 0) {
    return {
      ids: models.availableModels.map(({ modelId }) => modelId),
      current: models.currentModelId
    }
  }
  const option = modelSelectOption(response)
  return { ids: modelSelectOptionIds(option), current: option?.currentValue }
}

export const AGY_CONVERSATION_BACKEND: AcpConversationBackend = {
  record: (launch, response, cursor, reattach) => {
    const recorded = readAgyConversationBackend(cursor)
    const option = modelSelectOption(response)
    const startupModel = response.models?.currentModelId || option?.currentValue
    const model = reattach?.kept
      ? reattach.effectiveModel && reattach.effectiveModel !== startupModel
        ? reattach.effectiveModel
        : (recorded?.model ?? reattach.effectiveModel ?? startupModel)
      : startupModel || recorded?.model
    return JSON.stringify({
      v: 1,
      auth: recorded?.auth ?? authRoute(launch),
      ...(model && model.length <= 256 ? { model } : {})
    })
  },
  withModel: (cursor, model) => {
    const recorded = readAgyConversationBackend(cursor)
    if (!recorded || !model || model.length > 256 || recorded.model === model) {
      return undefined
    }
    return JSON.stringify({ ...recorded, model })
  },
  movedBeforeResume: (cursor, launch) => {
    const recorded = readAgyConversationBackend(cursor)
    return recorded !== undefined && recorded.auth !== authRoute(launch)
  },
  movedAfterResume: (cursor, response) => {
    const model = readAgyConversationBackend(cursor)?.model
    const { ids, current } = resumeModelInventory(response)
    return Boolean(
      ids.length && ((model && !ids.includes(model)) || (current && !ids.includes(current)))
    )
  },
  offeredResumeModel: (cursor, response) => {
    const model = readAgyConversationBackend(cursor)?.model
    return model && resumeModelInventory(response).ids.includes(model) ? model : undefined
  }
}
